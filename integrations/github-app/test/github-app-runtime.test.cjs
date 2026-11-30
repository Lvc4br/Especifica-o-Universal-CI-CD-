const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const runtimeModule = import("../dist/github-app-runtime.js");

const secret = "runtime-test-secret";
const payload = {
  action: "opened",
  installation: { id: 123 },
  repository: { id: 456, full_name: "owner/repo" },
  pull_request: { number: 8, head: { sha: "b".repeat(40) } }
};
function request(deliveryId = "runtime-delivery") {
  const rawBody = Buffer.from(JSON.stringify(payload));
  return {
    rawBody,
    signature: `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`,
    deliveryId,
    eventName: "pull_request"
  };
}
function makePool({ gate } = {}) {
  const deliveries = new Map();
  const jobs = new Map();
  return {
    deliveries,
    jobs,
    async connect() {
      return {
        async query(sql, values = []) {
          if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: 0 };
          if (sql.startsWith("INSERT INTO uci_cd_deliveries")) {
            if (gate) await gate;
            const [id, , digest] = values;
            if (deliveries.has(id)) return { rows: [], rowCount: 0 };
            deliveries.set(id, digest);
            return { rows: [{ delivery_id: id }], rowCount: 1 };
          }
          if (sql.startsWith("SELECT payload_digest")) {
            return { rows: [{ payload_digest: deliveries.get(values[0]) }], rowCount: 1 };
          }
          if (sql.startsWith("INSERT INTO uci_cd_jobs")) {
            const [id, installationId, repositoryId, repository, number, sha] = values;
            const key = [installationId, repositoryId, repository, number, sha].join(":");
            if (jobs.has(key)) return { rows: [], rowCount: 0 };
            jobs.set(key, id);
            return { rows: [{ id }], rowCount: 1 };
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        },
        release() {}
      };
    }
  };
}

test("composes signed webhook intake with PostgreSQL orchestration", async () => {
  const { GitHubAppRuntime } = await runtimeModule;
  const pool = makePool();
  const runtime = new GitHubAppRuntime({
    pool, webhookSecret: secret,
    now: () => new Date("2026-11-29T20:00:00.000Z")
  });
  assert.deepEqual(runtime.getHealth(), {
    state: "ready", activeWebhookRequests: 0, healthy: true
  });
  assert.equal((await runtime.handleWebhook(request())).disposition, "accepted");
  assert.equal(pool.deliveries.size, 1);
  assert.equal(pool.jobs.size, 1);
});

test("deduplicates deliveries through the PostgreSQL store", async () => {
  const { GitHubAppRuntime } = await runtimeModule;
  const runtime = new GitHubAppRuntime({ pool: makePool(), webhookSecret: secret });
  const req = request();
  assert.equal((await runtime.handleWebhook(req)).disposition, "accepted");
  assert.equal((await runtime.handleWebhook(req)).disposition, "duplicate");
});

test("drains active requests and rejects new work during shutdown", async () => {
  const { GitHubAppRuntime } = await runtimeModule;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const runtime = new GitHubAppRuntime({ pool: makePool({ gate }), webhookSecret: secret });
  const pending = runtime.handleWebhook(request());
  await Promise.resolve();
  const shutdown = runtime.shutdown();
  assert.equal(runtime.getHealth().state, "stopping");
  await assert.rejects(runtime.handleWebhook(request("late-delivery")), /not accepting requests/);
  release();
  assert.equal((await pending).disposition, "accepted");
  await shutdown;
  assert.deepEqual(runtime.getHealth(), {
    state: "stopped", activeWebhookRequests: 0, healthy: false
  });
  await assert.doesNotReject(shutdown);
});

test("closes the pool only when host explicitly supplies ownership hook", async () => {
  const { GitHubAppRuntime } = await runtimeModule;
  let closes = 0;
  const runtime = new GitHubAppRuntime({
    pool: makePool(), webhookSecret: secret,
    closePool: async () => { closes += 1; }
  });
  await runtime.shutdown();
  assert.equal(closes, 1);
});

test("validates runtime configuration and reports shutdown failure", async () => {
  const { GitHubAppRuntime } = await runtimeModule;
  assert.throws(() => new GitHubAppRuntime({ pool: makePool(), webhookSecret: " " }), /webhookSecret/);
  assert.throws(() => new GitHubAppRuntime({
    pool: makePool(), webhookSecret: secret, maxBodyBytes: 0
  }), /maxBodyBytes/);
  const runtime = new GitHubAppRuntime({
    pool: makePool(), webhookSecret: secret,
    closePool: async () => { throw new Error("pool close failed"); }
  });
  await assert.rejects(runtime.shutdown(), /pool close failed/);
  assert.equal(runtime.getHealth().state, "failed");
});
