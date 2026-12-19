const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, createHash } = require("node:crypto");

function webhookEnv() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    DATABASE_URL: "postgresql://user:password@db.example.test/uci?sslmode=verify-full",
    GITHUB_APP_ID: "123",
    GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString().trim(),
    GITHUB_WEBHOOK_SECRET: "w".repeat(32)
  };
}

function fakePoolClass() {
  let ended = 0;
  class FakePool {
    async query() { return { rows: [{ value: 1 }], rowCount: 1 }; }
    async connect() {
      return {
        async query(sql) {
          if (sql.startsWith("SELECT version, name, checksum")) {
            const { loadPostgresMigrations } = await import("../dist/postgres-migration-loader.js");
            const migrations = await loadPostgresMigrations();
            return { rows: migrations.map(m => ({
              version: m.version,
              name: m.name,
              checksum: createHash("sha256").update(m.sql, "utf8").digest("hex")
            })), rowCount: migrations.length };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
    async end() { ended += 1; }
  }
  return { FakePool, ended: () => ended };
}

test("hosted webhook registers PostgreSQL handlers only after readiness and closes pool after HTTP shutdown", async () => {
  const { runHostedProbotWebhookProcess } = await import("../dist/hosted-probot-webhook-process.js");
  const { FakePool, ended } = fakePoolClass();
  const controller = new AbortController();
  const events = [];
  const order = [];
  const app = { on(event) { events.push(event); } };

  const result = await runHostedProbotWebhookProcess({
    env: webhookEnv(),
    Pool: FakePool,
    app,
    signal: controller.signal,
    onReady: runtime => { order.push("ready:" + runtime.migrationState.migrationCount); },
    run: async (_runtime, signal) => {
      order.push("http-start");
      assert.equal(signal.aborted, false);
      controller.abort();
      order.push("http-stop");
      return "stopped";
    }
  });

  assert.equal(result, "stopped");
  assert.deepEqual(order, ["ready:13", "http-start", "http-stop"]);
  assert.ok(events.includes("pull_request.opened"));
  assert.ok(events.includes("pull_request.synchronize"));
  assert.ok(events.includes("installation.created"));
  assert.ok(events.includes("installation_repositories.removed"));
  assert.equal(ended(), 1);
});

test("hosted webhook closes pool when the HTTP host fails", async () => {
  const { runHostedProbotWebhookProcess } = await import("../dist/hosted-probot-webhook-process.js");
  const { FakePool, ended } = fakePoolClass();
  await assert.rejects(runHostedProbotWebhookProcess({
    env: webhookEnv(),
    Pool: FakePool,
    app: { on() {} },
    signal: new AbortController().signal,
    run: async () => { throw new Error("HTTP host failed"); }
  }), /HTTP host failed/);
  assert.equal(ended(), 1);
});
