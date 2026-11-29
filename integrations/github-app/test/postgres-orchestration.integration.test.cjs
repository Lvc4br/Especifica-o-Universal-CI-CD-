const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { PostgresOrchestrationStore } = require("../dist/postgres-store.js");

const databaseUrl = process.env.DATABASE_URL;

test("PostgreSQL integration: atomic idempotency and concurrent enqueue", {
  skip: !databaseUrl && "DATABASE_URL is not configured"
}, async (t) => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: databaseUrl, max: 12 });
  const suffix = randomUUID();
  const repository = "integration/" + suffix;
  const usedDeliveryIds = [];
  t.after(async () => {
    if (usedDeliveryIds.length) {
      await pool.query("DELETE FROM uci_cd_jobs WHERE repository = $1", [repository]);
      await pool.query("DELETE FROM uci_cd_deliveries WHERE delivery_id = ANY($1::text[])", [usedDeliveryIds]);
    }
    await pool.end();
  });

  const migrationPath = path.join(__dirname, "../migrations/001_orchestration.sql");
  await pool.query(fs.readFileSync(migrationPath, "utf8"));
  const identityMigrationPath = path.join(__dirname, "../migrations/003_job_installation_identity.sql");
  const identityMigration = fs.readFileSync(identityMigrationPath, "utf8");
  await pool.query(identityMigration);
  await pool.query(identityMigration); // Migration must be safe to reapply.

  const store = new PostgresOrchestrationStore(pool);
  const now = new Date().toISOString();
  const headSha = "b".repeat(40);
  const makeJob = (sha = headSha, state = "queued", installationId = 321, repositoryId = 654) => ({
    id: repository + ":12:" + sha,
    repository,
    pullRequestNumber: 12,
    headSha: sha,
    state,
    installationId,
    repositoryId,
    createdAt: now,
    updatedAt: now
  });
  const makeDelivery = (id = randomUUID(), digest = "sha256:" + suffix) => {
    usedDeliveryIds.push(id);
    return {
      deliveryId: id,
      receivedAt: now,
      payloadDigest: digest
    };
  };

  await t.test("first delivery is committed and replay is idempotent", async () => {
    const delivery = makeDelivery();
    assert.equal(await store.enqueueDeliveryAndJob(delivery, makeJob()), "accepted");
    assert.equal(await store.enqueueDeliveryAndJob(delivery, makeJob()), "duplicate-delivery");

    const deliveries = await pool.query(
      "SELECT delivery_id FROM uci_cd_deliveries WHERE delivery_id = $1",
      [delivery.deliveryId]
    );
    const jobs = await pool.query(
      "SELECT id, installation_id, repository_id FROM uci_cd_jobs WHERE repository = $1 AND pull_request_number = $2 AND head_sha = $3",
      [repository, 12, headSha]
    );
    assert.equal(deliveries.rowCount, 1);
    assert.equal(jobs.rowCount, 1);
    assert.equal(jobs.rows[0].installation_id, "321");
    assert.equal(jobs.rows[0].repository_id, "654");
  });

  await t.test("duplicate PR head refreshes the installation identity", async () => {
    const delivery = makeDelivery();
    assert.equal(
      await store.enqueueDeliveryAndJob(delivery, makeJob(headSha, "queued", 999, 888)),
      "duplicate-job"
    );
    const jobs = await pool.query(
      "SELECT installation_id, repository_id FROM uci_cd_jobs WHERE repository = $1 AND pull_request_number = $2 AND head_sha = $3",
      [repository, 12, headSha]
    );
    assert.equal(jobs.rows[0].installation_id, "999");
    assert.equal(jobs.rows[0].repository_id, "888");
  });

  await t.test("parallel deliveries create exactly one job", async () => {
    const concurrentSha = "c".repeat(40);
    const deliveries = Array.from({ length: 8 }, () => makeDelivery());
    const results = await Promise.all(
      deliveries.map((delivery) => store.enqueueDeliveryAndJob(delivery, makeJob(concurrentSha)))
    );
    assert.equal(results.filter((result) => result === "accepted").length, 1);
    assert.equal(results.filter((result) => result === "duplicate-job").length, 7);

    const jobs = await pool.query(
      "SELECT id FROM uci_cd_jobs WHERE repository = $1 AND pull_request_number = $2 AND head_sha = $3",
      [repository, 12, concurrentSha]
    );
    assert.equal(jobs.rowCount, 1);
  });

  await t.test("failed job insert rolls back the delivery claim", async () => {
    const delivery = makeDelivery();
    await assert.rejects(
      store.enqueueDeliveryAndJob(delivery, makeJob("d".repeat(40), "not-a-valid-state")),
      /check constraint|violates check constraint/i
    );

    const persisted = await pool.query(
      "SELECT delivery_id FROM uci_cd_deliveries WHERE delivery_id = $1",
      [delivery.deliveryId]
    );
    assert.equal(persisted.rowCount, 0);
  });

  await t.test("delivery ID reuse with another digest is rejected", async () => {
    const delivery = makeDelivery();
    assert.equal(await store.enqueueDeliveryAndJob(delivery, makeJob("e".repeat(40))), "accepted");
    await assert.rejects(
      store.enqueueDeliveryAndJob(
        { ...delivery, payloadDigest: "sha256:different" },
        makeJob("f".repeat(40))
      ),
      /reused with a different payload digest/
    );
  });
});
