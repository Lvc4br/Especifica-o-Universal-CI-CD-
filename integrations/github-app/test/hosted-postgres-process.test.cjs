const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, createHash } = require("node:crypto");

function env() {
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
            return { rows: migrations.map(m => ({ version: m.version, name: m.name, checksum: createHash("sha256").update(m.sql, "utf8").digest("hex") })), rowCount: migrations.length };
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

test("hosted process runs only after readiness and closes its pool after shutdown", async () => {
  const { runHostedPostgresProcess } = await import("../dist/hosted-postgres-process.js");
  const { FakePool, ended } = fakePoolClass();
  const controller = new AbortController();
  const order = [];
  await runHostedPostgresProcess({
    role: "webhook-api", env: env(), Pool: FakePool, signal: controller.signal,
    onReady: runtime => { order.push("ready:" + runtime.migrationState.migrationCount); },
    run: async (_runtime, signal) => { order.push("run"); controller.abort(); assert.equal(signal.aborted, true); }
  });
  assert.deepEqual(order, ["ready:13", "run"]);
  assert.equal(ended(), 1);
});

test("hosted process closes its pool when the role runner fails", async () => {
  const { runHostedPostgresProcess } = await import("../dist/hosted-postgres-process.js");
  const { FakePool, ended } = fakePoolClass();
  await assert.rejects(runHostedPostgresProcess({
    role: "webhook-api", env: env(), Pool: FakePool, signal: new AbortController().signal,
    run: async () => { throw new Error("role failed"); }
  }), /role failed/);
  assert.equal(ended(), 1);
});


test("hosted process closes the pool when the readiness callback fails", async () => {
  const { runHostedPostgresProcess } = await import("../dist/hosted-postgres-process.js");
  const { FakePool, ended } = fakePoolClass();
  await assert.rejects(runHostedPostgresProcess({
    role: "webhook-api", env: env(), Pool: FakePool,
    signal: new AbortController().signal,
    onReady: async () => { throw new Error("readiness observer failed"); },
    run: async () => { throw new Error("role must not start"); }
  }), /readiness observer failed/);
  assert.equal(ended(), 1);
});

test("hosted process skips role startup when shutdown arrives during readiness callback", async () => {
  const { runHostedPostgresProcess } = await import("../dist/hosted-postgres-process.js");
  const { FakePool, ended } = fakePoolClass();
  const controller = new AbortController();
  let roleStarted = false;
  const result = await runHostedPostgresProcess({
    role: "webhook-api", env: env(), Pool: FakePool, signal: controller.signal,
    onReady: async () => { controller.abort(new Error("shutdown during readiness")); },
    run: async () => { roleStarted = true; }
  });
  assert.equal(result, undefined);
  assert.equal(roleStarted, false);
  assert.equal(ended(), 1);
});
