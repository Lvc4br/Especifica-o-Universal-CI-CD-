const test = require("node:test");
const assert = require("node:assert/strict");

test("hosted PostgreSQL pool enforces verified TLS and bounded timeouts", async () => {
  const { createHostedPostgresPool } = await import("../dist/hosted-postgres-pool.js");
  let received;
  class FakePool {
    constructor(config) { received = config; }
    async connect() { throw new Error("unused"); }
    async query() { return { rows: [], rowCount: 0 }; }
    async end() {}
  }
  const pool = createHostedPostgresPool("postgresql://user:password@db.example.test:5432/uci?sslmode=verify-full&application_name=uci", FakePool);
  assert.ok(pool);
  assert.equal(received.ssl.rejectUnauthorized, true);
  assert.equal(received.connectionString.includes("sslmode"), false);
  assert.equal(received.connectionString.includes("application_name=uci"), true);
  assert.equal(received.max, 10);
  assert.equal(received.connectionTimeoutMillis, 5000);
  assert.equal(received.statement_timeout, 15000);
  assert.equal(received.query_timeout, 20000);
  assert.equal(received.lock_timeout, 5000);
  assert.equal(received.keepAlive, true);
});

test("hosted PostgreSQL pool rejects insecure URLs and invalid limits before construction", async () => {
  const { createHostedPostgresPool } = await import("../dist/hosted-postgres-pool.js");
  let constructions = 0;
  class FakePool { constructor() { constructions += 1; } }
  for (const url of [
    "postgresql://user:password@db.example.test/uci",
    "postgresql://user:password@db.example.test/uci?sslmode=require",
    "postgresql://user:password@db.example.test/uci?sslmode=verify-full&sslmode=verify-ca"
  ]) assert.throws(() => createHostedPostgresPool(url, FakePool));
  assert.throws(() => createHostedPostgresPool("postgresql://user:password@db.example.test/uci?sslmode=verify-full", FakePool, { maxConnections: 0 }));
  assert.equal(constructions, 0);
});
