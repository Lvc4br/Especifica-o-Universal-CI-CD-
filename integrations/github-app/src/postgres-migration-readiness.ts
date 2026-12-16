import { createHash } from "node:crypto";
import type { PgPoolLike, PostgresMigration } from "./postgres-store.js";

const MIGRATION_ADVISORY_LOCK = 1948327411;
const MAX_MIGRATION_BYTES = 5 * 1024 * 1024;

export class PostgresMigrationReadinessError extends Error {
  readonly code: "MIGRATIONS_NOT_READY" | "MIGRATION_HISTORY_MISMATCH";

  constructor(code: "MIGRATIONS_NOT_READY" | "MIGRATION_HISTORY_MISMATCH", message: string) {
    super(message);
    this.name = "PostgresMigrationReadinessError";
    this.code = code;
  }
}

/**
 * Verify that the database has exactly the reviewed migration set applied.
 * Shares the migration runner's advisory lock so readiness cannot observe a
 * partially applied release. This function is read-only and never migrates.
 */
export async function verifyPostgresMigrationState(
  pool: PgPoolLike,
  migrations: readonly PostgresMigration[]
): Promise<{ appliedVersion: number; migrationCount: number }> {
  if (!pool || typeof pool.connect !== "function" || !Array.isArray(migrations) || migrations.length === 0) {
    throw new TypeError("A PostgreSQL pool and a non-empty migration list are required");
  }

  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  const expected = ordered.map((migration, index) => {
    if (!migration || migration.version !== index + 1 ||
        typeof migration.name !== "string" || !/^[a-z0-9_-]{1,100}$/.test(migration.name) ||
        typeof migration.sql !== "string" || migration.sql.trim().length === 0 ||
        Buffer.byteLength(migration.sql, "utf8") > MAX_MIGRATION_BYTES) {
      throw new TypeError("Migration set is invalid or not contiguous from version 1");
    }
    return {
      version: migration.version,
      name: migration.name,
      checksum: createHash("sha256").update(migration.sql, "utf8").digest("hex")
    };
  });
  if (new Set(expected.map(item => item.name)).size !== expected.length) {
    throw new TypeError("Migration set contains duplicate names");
  }

  const client = await pool.connect();
  let locked = false;
  try {
    await client.query("SELECT pg_advisory_lock_shared(" + MIGRATION_ADVISORY_LOCK + ")");
    locked = true;
    let rows: Array<{ version: number; name: string; checksum: string }>;
    try {
      const result = await client.query<{ version: number; name: string; checksum: string }>(
        "SELECT version, name, checksum FROM uci_cd_schema_migrations ORDER BY version"
      );
      if (!result || !Array.isArray(result.rows)) {
        throw new TypeError("Migration ledger query returned an invalid row set");
      }
      rows = result.rows;
    } catch {
      throw new PostgresMigrationReadinessError(
        "MIGRATIONS_NOT_READY",
        "PostgreSQL migration ledger is unavailable; apply the reviewed migrations before starting this role."
      );
    }

    for (let index = 0; index < rows.length; index += 1) {
      const actual = rows[index];
      if (!actual || !Number.isSafeInteger(Number(actual.version)) ||
          Number(actual.version) <= 0 ||
          typeof actual.name !== "string" || !/^[a-z0-9_-]{1,100}$/.test(actual.name) ||
          typeof actual.checksum !== "string" || !/^[a-f0-9]{64}$/.test(actual.checksum.trim())) {
        throw new PostgresMigrationReadinessError(
          "MIGRATION_HISTORY_MISMATCH",
          "PostgreSQL migration history contains a malformed ledger entry."
        );
      }
    }

    if (rows.length !== expected.length) {
      throw new PostgresMigrationReadinessError(
        "MIGRATIONS_NOT_READY",
        "PostgreSQL schema is not at the expected migration version."
      );
    }
    for (let index = 0; index < expected.length; index += 1) {
      const actual = rows[index];
      const wanted = expected[index];
      if (!actual || !wanted || Number(actual.version) !== wanted.version ||
          actual.name !== wanted.name || actual.checksum.trim() !== wanted.checksum) {
        throw new PostgresMigrationReadinessError(
          "MIGRATION_HISTORY_MISMATCH",
          "PostgreSQL migration history differs from the reviewed release migration set."
        );
      }
    }
    return { appliedVersion: expected.length, migrationCount: expected.length };
  } finally {
    if (locked) {
      try { await client.query("SELECT pg_advisory_unlock_shared(" + MIGRATION_ADVISORY_LOCK + ")"); }
      catch { /* releasing the client also releases the session lock */ }
    }
    client.release();
  }
}
