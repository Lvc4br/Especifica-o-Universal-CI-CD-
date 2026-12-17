import type {
  CheckRunPublicationStore
} from "./check-run-publisher.js";
import type { PgPoolLike } from "./postgres-store.js";

/**
 * Cross-process publication serialization backed by PostgreSQL advisory locks.
 * The lock is session-scoped so it remains held across remote GitHub requests;
 * a dedicated pooled connection is retained until the callback settles.
 */
export class PostgresCheckRunPublicationStore implements CheckRunPublicationStore {
  constructor(private readonly pool: PgPoolLike) {}

  async withPublicationLock<T>(key: string, work: () => Promise<T>): Promise<T> {
    if (!key.trim()) throw new TypeError("publication lock key is required");
    const client = await this.pool.connect();
    let locked = false;
    try {
      await client.query("SELECT pg_advisory_lock(hashtextextended($1, 0))", [key]);
      locked = true;
      return await work();
    } finally {
      if (locked) {
        try {
          await client.query("SELECT pg_advisory_unlock(hashtextextended($1, 0))", [key]);
        } finally {
          client.release();
        }
      } else {
        client.release();
      }
    }
  }

  async getCheckRunId(jobId: string): Promise<number | undefined> {
    if (!jobId.trim()) throw new TypeError("jobId is required");
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ check_run_id: string | number | null }>(
        "SELECT check_run_id FROM uci_cd_jobs WHERE id = $1",
        [jobId]
      );
      const value = result.rows[0]?.check_run_id;
      if (value == null) return undefined;
      const id = Number(value);
      if (!Number.isSafeInteger(id) || id <= 0) {
        throw new TypeError("Stored Check Run ID is invalid");
      }
      return id;
    } finally {
      client.release();
    }
  }

  async saveCheckRunId(jobId: string, checkRunId: number): Promise<void> {
    if (!jobId.trim()) throw new TypeError("jobId is required");
    if (!Number.isSafeInteger(checkRunId) || checkRunId <= 0) {
      throw new TypeError("checkRunId must be a positive safe integer");
    }
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `UPDATE uci_cd_jobs
         SET check_run_id = $1
         WHERE id = $2
           AND (check_run_id IS NULL OR check_run_id = $1)`,
        [checkRunId, jobId]
      );
      if (result.rowCount !== 1) {
        throw new Error("Check Run ID could not be persisted without replacing an existing ID");
      }
    } finally {
      client.release();
    }
  }
}
