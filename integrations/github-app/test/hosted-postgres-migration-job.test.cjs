const test = require("node:test");
const assert = require("node:assert/strict");

const DATABASE_URL = "postgresql://user:password@db.example.test/uci?sslmode=verify-full";

function fakePoolClass() {
  let ended = 0;
  const ledger = new Map();
  let appliedSql = 0;
  class FakePool {
    async query() { return { rows: [{ value: 1 }], rowCount: 1 }; }
    async connect() {
      return {
        async query(sql, values = []) {
          if (sql.startsWith("SELECT version, name, checksum")) {
            return { rows: [...ledger.values()].sort((a, b) => a.version - b.version), rowCount: ledger.size };
          }
          if (sql.startsWith("INSERT INTO uci_cd_schema_migrations")) {
            const [version, name, checksum] = values;
            ledger.set(version, { version, name, checksum });
            return { rows: [], rowCount: 1 };
          }
          if (sql.startsWith("CREATE TABLE IF NOT EXISTS uci_cd_schema_migrations") || sql === "BEGIN" || sql === "COMMIT" ||
              sql === "ROLLBACK" || sql.startsWith("SELECT pg_advisory_")) {
            return { rows: [], rowCount: 0 };
          }
          appliedSql += 1;
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
    async end() { ended += 1; }
  }
  return { FakePool, ended: () => ended, ledger, appliedSql: () => appliedSql };
}

test("one-shot migration job applies the full ledger and is idempotent", async () => {
  const { runHostedPostgresMigrationJob } = await import("../dist/hosted-postgres-migration-job.js");
  const { loadPostgresMigrations } = await import("../dist/postgres-migration-loader.js");
  const expectedMigrationCount = (await loadPostgresMigrations()).length;
  const { FakePool, ended, ledger, appliedSql } = fakePoolClass();
  const first = await runHostedPostgresMigrationJob({
    env: { DATABASE_URL }, Pool: FakePool
  });
  assert.equal(first.applied.length, expectedMigrationCount);
  assert.deepEqual(first.alreadyApplied, []);
  assert.equal(ledger.size, expectedMigrationCount);
  assert.equal(appliedSql(), expectedMigrationCount);
  assert.equal(ended(), 1);

  const second = await runHostedPostgresMigrationJob({
    env: { DATABASE_URL }, Pool: FakePool
  });
  assert.deepEqual(second.applied, []);
  assert.equal(second.alreadyApplied.length, expectedMigrationCount);
  assert.equal(appliedSql(), expectedMigrationCount);
  assert.equal(ended(), 2);
});

test("migration job rejects App-only configuration requirements and closes on DB failure", async () => {
  const { runHostedPostgresMigrationJob } = await import("../dist/hosted-postgres-migration-job.js");
  const { FakePool, ended } = fakePoolClass();
  await assert.rejects(runHostedPostgresMigrationJob({
    env: { DATABASE_URL: "postgresql://user:password@db.example.test/uci?sslmode=require" },
    Pool: FakePool
  }), /DATABASE_URL must use sslmode/);
  assert.equal(ended(), 0);

  class FailingPool extends FakePool {
    async query() { throw new Error("database unavailable"); }
  }
  await assert.rejects(runHostedPostgresMigrationJob({
    env: { DATABASE_URL }, Pool: FailingPool
  }), /database unavailable/);
  assert.equal(ended(), 1);
});
