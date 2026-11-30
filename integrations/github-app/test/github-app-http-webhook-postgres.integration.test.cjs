const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHmac } = require("node:crypto");
const { Pool } = require("pg");
const { createGitHubAppHttpHost } = require("../dist/github-app-http-host.js");
const { GitHubAppWorkerRuntime } = require("../dist/github-app-worker-runtime.js");

const databaseUrl = process.env.DATABASE_URL;
const secret = "integration-webhook-secret";

function signature(body) {
  return "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
}

test("HTTP webhook host verifies signatures and atomically enqueues PostgreSQL deliveries", {
  skip: !databaseUrl && "DATABASE_URL is not configured"
}, async (t) => {
  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  let host;
  let schemaReady = false;
  const suffix = randomUUID();
  const repository = "http-integration/" + suffix;
  const deliveryId = randomUUID();
  const deliveryIds = [deliveryId];
  const headSha = "d".repeat(40);
  const body = JSON.stringify({
    action: "opened",
    installation: { id: 123 },
    repository: { id: 456, full_name: repository },
    pull_request: { number: 17, head: { sha: headSha } }
  });
  t.after(async () => {
    try {
      if (schemaReady) {
        await pool.query("DELETE FROM uci_cd_jobs WHERE repository = $1", [repository]);
        await pool.query("DELETE FROM uci_cd_deliveries WHERE delivery_id = ANY($1::text[])", [deliveryIds]);
      }
    } finally {
      try {
        await host?.close();
      } finally {
        await pool.end();
      }
    }
  });

  const workerRuntime = new GitHubAppWorkerRuntime({
    worker: { async processNext() { return { status: "idle" }; } },
    idlePollIntervalMs: 100
  });
  host = await createGitHubAppHttpHost({
    webhook: {
      pool,
      async getWebhookSecret() { return secret; }
    },
    workerRuntime
  });

  await pool.query(fs.readFileSync(
    path.join(__dirname, "../migrations/001_orchestration.sql"), "utf8"
  ));
  await pool.query(fs.readFileSync(
    path.join(__dirname, "../migrations/002_job_leases.sql"), "utf8"
  ));
  await pool.query(fs.readFileSync(
    path.join(__dirname, "../migrations/003_check_run_reconciliation.sql"), "utf8"
  ));
  await pool.query(fs.readFileSync(
    path.join(__dirname, "../migrations/004_installation_scoped_jobs.sql"), "utf8"
  ));
  schemaReady = true;
  const address = await host.listen({ port: 0, host: "127.0.0.1" });
  const url = `http://127.0.0.1:${address.port}/webhooks/github`;


  const send = async (id, bodyValue, signatureValue = signature(bodyValue)) => fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-hub-signature-256": signatureValue,
      "x-github-delivery": id,
      "x-github-event": "pull_request"
    },
    body: bodyValue
  });

  await t.test("accepts a valid signed pull_request event and persists one delivery/job", async () => {
    const response = await send(deliveryId, body);
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { ok: true, disposition: "accepted" });
    const deliveries = await pool.query(
      "SELECT delivery_id FROM uci_cd_deliveries WHERE delivery_id = $1", [deliveryId]
    );
    const jobs = await pool.query(
      "SELECT id, installation_id, repository_id FROM uci_cd_jobs WHERE repository = $1 AND pull_request_number = 17 AND head_sha = $2",
      [repository, headSha]
    );
    assert.equal(deliveries.rowCount, 1);
    assert.equal(jobs.rowCount, 1);
    assert.equal(Number(jobs.rows[0].installation_id), 123);
    assert.equal(Number(jobs.rows[0].repository_id), 456);
  });

  await t.test("same delivery replay is acknowledged as duplicate", async () => {
    const response = await send(deliveryId, body);
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { ok: true, disposition: "duplicate" });
  });

  await t.test("new delivery for the same PR head is recorded without a second job", async () => {
    const secondDelivery = randomUUID();
    deliveryIds.push(secondDelivery);
    const response = await send(secondDelivery, body);
    assert.equal(response.status, 202);
    assert.deepEqual(await response.json(), { ok: true, disposition: "stale" });
    const jobs = await pool.query(
      "SELECT id FROM uci_cd_jobs WHERE repository = $1 AND pull_request_number = 17 AND head_sha = $2",
      [repository, headSha]
    );
    assert.equal(jobs.rowCount, 1);
  });

  await t.test("rejects a bad signature without persisting delivery or job", async () => {
    const invalidDelivery = randomUUID();
    deliveryIds.push(invalidDelivery);
    const response = await send(invalidDelivery, body, "sha256=" + "0".repeat(64));
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { ok: false, errorCode: "invalid_signature" });
    const deliveries = await pool.query(
      "SELECT delivery_id FROM uci_cd_deliveries WHERE delivery_id = $1", [invalidDelivery]
    );
    assert.equal(deliveries.rowCount, 0);
  });
});
