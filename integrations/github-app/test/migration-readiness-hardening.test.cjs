const test = require("node:test");
const assert = require("node:assert/strict");

test("PostgreSQL migration readiness rejects malformed ledger rows without leaking runtime errors", async () => {
  const { verifyPostgresMigrationState } = await import("../dist/postgres-migration-readiness.js");
  const migration = { version: 1, name: "initial", sql: "SELECT 1;" };
  const malformedRows = [
    [{ version: 1, name: "initial", checksum: null }],
    [{ version: 1, name: "initial", checksum: "not-a-checksum" }],
    [{ version: "not-a-version", name: "initial", checksum: "0".repeat(64) }],
    [{ version: 1, name: {}, checksum: "0".repeat(64) }]
  ];

  for (const rows of malformedRows) {
    let released = false;
    const pool = {
      async connect() {
        return {
          async query(sql) {
            if (sql.startsWith("SELECT version, name, checksum")) return { rows, rowCount: rows.length };
            return { rows: [], rowCount: 0 };
          },
          release() { released = true; }
        };
      }
    };

    await assert.rejects(
      verifyPostgresMigrationState(pool, [migration]),
      error => error.code === "MIGRATION_HISTORY_MISMATCH"
    );
    assert.equal(released, true);
  }
});

test("PostgreSQL migration readiness rejects an invalid query result shape", async () => {
  const { verifyPostgresMigrationState } = await import("../dist/postgres-migration-readiness.js");
  const pool = {
    async connect() {
      return {
        async query(sql) {
          if (sql.startsWith("SELECT version, name, checksum")) return { rows: null, rowCount: 0 };
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
  await assert.rejects(
    verifyPostgresMigrationState(pool, [{ version: 1, name: "initial", sql: "SELECT 1;" }]),
    error => error.code === "MIGRATIONS_NOT_READY"
  );
});
