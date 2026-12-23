import { createHash } from "node:crypto";
import type {
  AtomicEnqueueResult,
  DeliveryRecord,
  OrchestrationStore,
  PipelineJob
} from "./orchestration.js";

export interface PgQueryResult<Row = Record<string, unknown>> {
  rows: Row[];
  rowCount: number | null;
}

export interface PgQueryable {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: readonly unknown[]
  ): Promise<PgQueryResult<Row>>;
}

export interface PgClientLike extends PgQueryable {
  release(error?: Error | boolean): void;
}

export interface PgPoolLike {
  connect(): Promise<PgClientLike>;
}

/**
 * PostgreSQL implementation of the atomic delivery + job enqueue contract.
 *
 * The pool is injected so this package does not own connection configuration,
 * credentials, TLS policy, or pool lifecycle.
 */
export class PostgresOrchestrationStore implements OrchestrationStore {
  constructor(private readonly pool: PgPoolLike) {}

  async enqueueDeliveryAndJob(
    record: DeliveryRecord,
    job: PipelineJob
  ): Promise<AtomicEnqueueResult> {
    const client = await this.pool.connect();
    let transactionOpen = false;

    try {
      await client.query("BEGIN");
      transactionOpen = true;

      const deliveryInsert = await client.query<{ delivery_id: string }>(
        `INSERT INTO uci_cd_deliveries (delivery_id, received_at, payload_digest)
         VALUES ($1, $2, $3)
         ON CONFLICT (delivery_id) DO NOTHING
         RETURNING delivery_id`,
        [record.deliveryId, record.receivedAt, record.payloadDigest]
      );

      if (deliveryInsert.rows.length === 0) {
        const existing = await client.query<{ payload_digest: string }>(
          "SELECT payload_digest FROM uci_cd_deliveries WHERE delivery_id = $1",
          [record.deliveryId]
        );

        if (existing.rows[0]?.payload_digest !== record.payloadDigest) {
          throw new Error("Webhook delivery ID was reused with a different payload digest");
        }

        await client.query("COMMIT");
        transactionOpen = false;
        return "duplicate-delivery";
      }

      const jobInsert = await client.query<{ id: string }>(
        `INSERT INTO uci_cd_jobs
           (id, repository, pull_request_number, head_sha, state, check_run_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (repository, pull_request_number, head_sha) DO NOTHING
         RETURNING id`,
        [
          job.id,
          job.repository,
          job.pullRequestNumber,
          job.headSha,
          job.state,
          job.checkRunId ?? null,
          job.createdAt,
          job.updatedAt
        ]
      );

      const result: AtomicEnqueueResult = jobInsert.rows.length > 0
        ? "accepted"
        : "duplicate-job";

      // The initial Check Run is a durable consequence of accepting a new job.
      // Insert it in the same transaction so a committed job can never be
      // stranded without its queued publication intent.
      if (jobInsert.rows.length > 0) {
        await client.query(
          `INSERT INTO uci_cd_check_run_outbox
             (job_id, event_type, payload, created_at, available_at)
           VALUES ($1, 'job_queued', '{}'::jsonb, clock_timestamp(), clock_timestamp())
           ON CONFLICT (job_id, event_type) DO NOTHING`,
          [job.id]
        );
      }

      await client.query("COMMIT");
      transactionOpen = false;
      return result;
    } catch (error) {
      if (transactionOpen) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // Preserve the original transaction failure.
        }
      }
      throw error;
    } finally {
      client.release();
    }
  }
}


export interface PostgresMigration {
  version: number;
  name: string;
  sql: string;
}

export interface PostgresMigrationResult {
  applied: number[];
  alreadyApplied: number[];
}

/**
 * Apply reviewed SQL migrations once, in version order.
 *
 * The session-level advisory lock serializes concurrent deploy jobs. Each
 * migration and its checksum record commit atomically. Existing version/name
 * or checksum drift fails closed; this function never edits prior records.
 * The caller owns migration file loading and the pool lifecycle.
 */
export async function applyPostgresMigrations(
  pool: PgPoolLike,
  migrations: readonly PostgresMigration[]
): Promise<PostgresMigrationResult> {
  if (!pool || typeof pool.connect !== "function" || !Array.isArray(migrations) || migrations.length === 0) {
    throw new TypeError("A PostgreSQL pool and a non-empty migration list are required");
  }

  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  const seenVersions = new Set<number>();
  const seenNames = new Set<string>();
  const prepared = ordered.map((migration) => {
    if (!migration || !Number.isSafeInteger(migration.version) || migration.version <= 0 ||
        typeof migration.name !== "string" || !/^[a-z0-9_-]{1,100}$/.test(migration.name) ||
        typeof migration.sql !== "string" || migration.sql.trim().length === 0 ||
        Buffer.byteLength(migration.sql, "utf8") > 5 * 1024 * 1024 ||
        seenVersions.has(migration.version) || seenNames.has(migration.name)) {
      throw new TypeError("Migration list contains an invalid or duplicate migration");
    }
    seenVersions.add(migration.version);
    seenNames.add(migration.name);
    return {
      ...migration,
      checksum: createHash("sha256").update(migration.sql, "utf8").digest("hex")
    };
  });

  for (let index = 0; index < prepared.length; index += 1) {
    if (prepared[index]?.version !== index + 1) {
      throw new TypeError("Migration versions must be contiguous and start at 1");
    }
  }

  const client = await pool.connect();
  let locked = false;
  try {
    await client.query("SELECT pg_advisory_lock(1948327411)");
    locked = true;
    await client.query(
      `CREATE TABLE IF NOT EXISTS uci_cd_schema_migrations (
         version INTEGER PRIMARY KEY,
         name TEXT NOT NULL UNIQUE,
         checksum CHAR(64) NOT NULL,
         applied_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
       )`
    );

    const existing = await client.query<{ version: number; name: string; checksum: string }>(
      "SELECT version, name, checksum FROM uci_cd_schema_migrations ORDER BY version"
    );
    for (let index = 0; index < existing.rows.length; index += 1) {
      if (Number(existing.rows[index]?.version) !== index + 1) {
        throw new Error("Database migration history is not contiguous from version 1");
      }
    }
    const preparedByVersion = new Map(prepared.map((migration) => [migration.version, migration]));
    for (const row of existing.rows) {
      const version = Number(row.version);
      const migration = preparedByVersion.get(version);
      if (!migration || migration.name !== row.name || row.checksum.trim() !== migration.checksum) {
        throw new Error("Database migration history contains an unknown or modified migration at version " + version);
      }
    }
    const appliedByVersion = new Map(existing.rows.map((row) => [Number(row.version), row]));
    const knownNames = new Map(existing.rows.map((row) => [row.name, Number(row.version)]));
    const applied: number[] = [];
    const alreadyApplied: number[] = [];

    for (const migration of prepared) {
      const prior = appliedByVersion.get(migration.version);
      if (prior) {
        if (prior.name !== migration.name || prior.checksum.trim() !== migration.checksum) {
          throw new Error("Applied migration " + migration.version + " differs from the reviewed migration set");
        }
        alreadyApplied.push(migration.version);
        continue;
      }
      const priorVersion = knownNames.get(migration.name);
      if (priorVersion !== undefined) {
        throw new Error("Migration name " + migration.name + " is already recorded under another version");
      }

      await client.query("BEGIN");
      let transactionOpen = true;
      try {
        await client.query(migration.sql);
        await client.query(
          "INSERT INTO uci_cd_schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
          [migration.version, migration.name, migration.checksum]
        );
        await client.query("COMMIT");
        transactionOpen = false;
        applied.push(migration.version);
      } catch (error) {
        if (transactionOpen) {
          try { await client.query("ROLLBACK"); } catch { /* preserve migration failure */ }
        }
        throw error;
      }
    }

    return { applied, alreadyApplied };
  } finally {
    let releaseError: Error | undefined;
    if (locked) {
      try {
        await client.query("SELECT pg_advisory_unlock(1948327411)");
      } catch (error) {
        // node-postgres destroys a client released with an error. A normal
        // release would return this session-level lock to the pool still held.
        releaseError = error instanceof Error ? error : new Error("Could not release migration advisory lock");
      }
    }
    client.release(releaseError);
  }
}
