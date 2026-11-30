const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { createHmac } = require("node:crypto");
const serviceModule = import("../dist/github-app-webhook-service.js");

function createPool() {
  const calls = [];
  return {
    calls,
    async connect() {
      return {
        async query(sql, values = []) {
          calls.push({ sql, values });
          if (sql.includes("INSERT INTO uci_cd_deliveries")) {
            return { rows: [{ delivery_id: values[0] }], rowCount: 1 };
          }
          if (sql.includes("INSERT INTO uci_cd_jobs")) {
            return { rows: [{ id: values[0] }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
}
function makeRequest(secret, deliveryId = "service-delivery-1") {
  const body = Buffer.from(JSON.stringify({
    action: "opened",
    installation: { id: 123 },
    repository: { id: 456, full_name: "owner/repo" },
    pull_request: { number: 7, head: { sha: "d".repeat(40) } }
  }));
  const stream = Readable.from([body]);
  stream.method = "POST";
  stream.url = "/webhooks/github";
  stream.headers = {
    "x-hub-signature-256": "sha256=" + createHmac("sha256", secret).update(body).digest("hex"),
    "x-github-delivery": deliveryId,
    "x-github-event": "pull_request"
  };
  return stream;
}
function response() {
  return {
    statusCode: 200, headers: {}, headersSent: false, destroyed: false, body: "",
    setHeader(k,v) { this.headers[k.toLowerCase()] = v; },
    end(v) { this.body = v ?? ""; this.headersSent = true; },
    destroy() { this.destroyed = true; }
  };
}

test("composes secret retrieval, PostgreSQL intake, Node handler and graceful shutdown", async () => {
  const { createGitHubAppWebhookService } = await serviceModule;
  const secret = "service-webhook-secret";
  const pool = createPool();
  let secretReads = 0;
  let poolClosed = 0;
  const service = await createGitHubAppWebhookService({
    pool,
    getWebhookSecret: async () => { secretReads += 1; return secret; },
    closePool: async () => { poolClosed += 1; }
  });
  assert.equal(secretReads, 1);
  assert.deepEqual(service.getHealth(), {
    state: "ready", activeWebhookRequests: 0, healthy: true
  });

  const res = response();
  await service.handler(makeRequest(secret), res);
  assert.equal(res.statusCode, 202);
  assert.deepEqual(JSON.parse(res.body), { ok: true, disposition: "accepted" });
  assert.ok(pool.calls.some(call => call.sql.includes("INSERT INTO uci_cd_deliveries")));
  assert.ok(pool.calls.some(call => call.sql.includes("INSERT INTO uci_cd_jobs")));

  await service.shutdown();
  assert.equal(poolClosed, 1);
  assert.deepEqual(service.getHealth(), {
    state: "stopped", activeWebhookRequests: 0, healthy: false
  });
});

test("fails closed when secret retrieval fails or returns an empty value", async () => {
  const { createGitHubAppWebhookService } = await serviceModule;
  const pool = createPool();
  await assert.rejects(createGitHubAppWebhookService({
    pool, getWebhookSecret: async () => { throw new Error("secret manager unavailable"); }
  }), /secret manager unavailable/);
  await assert.rejects(createGitHubAppWebhookService({
    pool, getWebhookSecret: async () => " "
  }), /empty secret/);
});

test("validates service dependencies and body-size configuration", async () => {
  const { createGitHubAppWebhookService } = await serviceModule;
  await assert.rejects(createGitHubAppWebhookService({
    pool: {}, getWebhookSecret: async () => "secret"
  }), /PostgreSQL-compatible pool/);
  await assert.rejects(createGitHubAppWebhookService({
    pool: createPool(), getWebhookSecret: async () => "secret", maxBodyBytes: 0
  }), /maxBodyBytes/);
  await assert.rejects(createGitHubAppWebhookService({
    pool: createPool(), getWebhookSecret: async () => "secret", maxBodyBytes: 11 * 1024 * 1024
  }), /maxBodyBytes/);
});

test("shutdown drains in-flight intake before closing the pool", async () => {
  const { createGitHubAppWebhookService } = await serviceModule;
  const secret = "drain-secret";
  let releaseInsert;
  const gate = new Promise(resolve => { releaseInsert = resolve; });
  let poolClosed = 0;
  const pool = {
    async connect() {
      return {
        async query(sql, values = []) {
          if (sql.includes("INSERT INTO uci_cd_deliveries")) {
            await gate;
            return { rows: [{ delivery_id: values[0] }], rowCount: 1 };
          }
          if (sql.includes("INSERT INTO uci_cd_jobs")) return { rows: [{ id: values[0] }], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
  const service = await createGitHubAppWebhookService({
    pool, getWebhookSecret: async () => secret, closePool: async () => { poolClosed += 1; }
  });
  const request = makeRequest(secret, "drain-delivery");
  const res = response();
  const handling = service.handler(request, res);
  await new Promise(resolve => setImmediate(resolve));
  const stopping = service.shutdown();
  assert.equal(service.getHealth().state, "stopping");
  assert.equal(poolClosed, 0);
  releaseInsert();
  await handling;
  await stopping;
  assert.equal(poolClosed, 1);
  assert.equal(res.statusCode, 202);
});
