const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, createHash } = require("node:crypto");

function validEnv() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    DATABASE_URL: "postgresql://user:password@db.example.test/uci?sslmode=verify-full",
    GITHUB_APP_ID: "123",
    GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString().trim(),
    GITHUB_WEBHOOK_SECRET: "w".repeat(32)
  };
}

test("hosted PostgreSQL runtime validates config, connectivity and migrations before returning", async () => {
  const { openHostedPostgresRuntime } = await import("../dist/hosted-postgres-runtime.js");
  const { loadPostgresMigrations } = await import("../dist/postgres-migration-loader.js");
  const migrations = await loadPostgresMigrations();
  const rows = migrations.map(item => ({
    version: item.version, name: item.name,
    checksum: createHash("sha256").update(item.sql, "utf8").digest("hex")
  }));
  const env = validEnv();
  const statements = [];
  let released = 0;
  class FakePool {
    constructor(config) { this.config = config; }
    async connect() {
      return {
        async query(sql) {
          statements.push(sql);
          if (sql.startsWith("SELECT version, name, checksum")) return { rows, rowCount: rows.length };
          return { rows: [], rowCount: 0 };
        },
        release() { released += 1; }
      };
    }
    async query(sql) { statements.push(sql); return { rows: [{ value: 1 }], rowCount: 1 }; }
    async end() { statements.push("POOL_END"); }
  }
  const runtime = await openHostedPostgresRuntime({ role: "webhook-api", env, Pool: FakePool });
  assert.equal(runtime.migrationState.migrationCount, 13);
  assert.equal(runtime.config.role, "webhook-api");
  assert.equal(statements[0], "SELECT 1");
  assert.equal(released, 1);
  await runtime.close();
  await runtime.close();
  assert.equal(statements.filter(sql => sql === "POOL_END").length, 1);
});

test("hosted PostgreSQL runtime closes pool when database readiness fails", async () => {
  const { openHostedPostgresRuntime } = await import("../dist/hosted-postgres-runtime.js");
  const env = validEnv();
  let ended = 0;
  class FakePool {
    constructor() {}
    async connect() { throw new Error("unused"); }
    async query() { throw new Error("database unavailable"); }
    async end() { ended += 1; }
  }
  await assert.rejects(openHostedPostgresRuntime({ role: "webhook-api", env, Pool: FakePool }), /database unavailable/);
  assert.equal(ended, 1);
});
