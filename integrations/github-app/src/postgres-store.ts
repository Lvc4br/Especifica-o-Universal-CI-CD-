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
  release(): void;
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
           (id, repository, pull_request_number, head_sha, state, check_run_id, created_at, updated_at, installation_id, repository_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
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
          job.updatedAt,
          job.installationId ?? null,
          job.repositoryId ?? null
        ]
      );

      const inserted = jobInsert.rows.length > 0;
      if (!inserted) {
        const refreshed = await client.query(
          `UPDATE uci_cd_jobs
           SET installation_id = COALESCE($1, installation_id),
               repository_id = COALESCE($2, repository_id),
               updated_at = $3
           WHERE repository = $4 AND pull_request_number = $5 AND head_sha = $6`,
          [
            job.installationId ?? null,
            job.repositoryId ?? null,
            job.updatedAt,
            job.repository,
            job.pullRequestNumber,
            job.headSha
          ]
        );
        if (refreshed.rowCount === 0) {
          throw new Error("Existing PR head job disappeared during identity refresh");
        }
      }
      const result: AtomicEnqueueResult = inserted ? "accepted" : "duplicate-job";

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
