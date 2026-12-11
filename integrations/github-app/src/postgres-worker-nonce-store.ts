import type { PgPoolLike } from "./postgres-store.js";
import type { WorkerNonceStore } from "./worker-authentication.js";

/**
 * PostgreSQL-backed replay protection. The composite primary key is the
 * cross-instance serialization point; this adapter never uses process memory.
 */
export class PostgresWorkerNonceStore implements WorkerNonceStore {
  constructor(private readonly pool: PgPoolLike) {}

  async consumeNonce(input: {
    workerId: string;
    nonce: string;
    expiresAt: string;
  }): Promise<boolean> {
    if (typeof input.workerId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(input.workerId)) {
      throw new TypeError("workerId is malformed");
    }
    if (typeof input.nonce !== "string" || !/^[A-Fa-f0-9]{32,128}$/.test(input.nonce)) {
      throw new TypeError("nonce is malformed");
    }
    const expiry = Date.parse(input.expiresAt);
    if (!Number.isFinite(expiry)) throw new TypeError("expiresAt must be a valid timestamp");

    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      transactionOpen = true;

      // Permit reuse only after the previous nonce record has expired.
      await client.query(
        `DELETE FROM uci_cd_worker_nonces
         WHERE worker_id = $1 AND nonce = $2 AND expires_at <= NOW()`,
        [input.workerId, input.nonce]
      );
      const inserted = await client.query<{ worker_id: string }>(
        `INSERT INTO uci_cd_worker_nonces (worker_id, nonce, expires_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (worker_id, nonce) DO NOTHING
         RETURNING worker_id`,
        [input.workerId, input.nonce, new Date(expiry).toISOString()]
      );

      await client.query("COMMIT");
      transactionOpen = false;
      return inserted.rows.length === 1;
    } catch (error) {
      if (transactionOpen) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      }
      throw error;
    } finally {
      client.release();
    }
  }
}
