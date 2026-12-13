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
