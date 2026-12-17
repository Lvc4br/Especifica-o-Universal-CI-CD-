import type { PipelineJob } from "./orchestration.js";
import type { PgPoolLike } from "./postgres-store.js";
import type { CheckRunPublisher } from "./check-run-publisher.js";

export interface CheckRunOutboxRecord {
  id: number;
  jobId: string;
  eventType: "job_queued" | "job_running" | "job_cancelled" | "lease_expired" | "quality_gate_terminal";
  workerId?: string;
  leaseGeneration?: number;
  attempts: number;
  claimToken: string;
  job: PipelineJob & { leaseOwner?: string; leaseGeneration?: number };
}

export interface CheckRunOutboxPublicationContext {
  installationId: number;
  repositoryId: number;
  currentHeadSha: string;
  now: string;
}

export interface CheckRunOutboxContextResolver {
  /**
   * Resolve trusted installation/repository identity and the live PR head.
   * Implementations must use authenticated GitHub data, never outbox payload
   * values as authority. Return undefined when the installation/PR is gone.
   */
  resolve(record: CheckRunOutboxRecord): Promise<CheckRunOutboxPublicationContext | undefined>;
}

export interface PostgresCheckRunOutboxOptions {
  pool: PgPoolLike;
  publisher: Pick<CheckRunPublisher, "publish">;
  contextResolver: CheckRunOutboxContextResolver;
  finalizeQualityGate?: (input: { jobId: string; workerId: string; leaseGeneration: number }) => Promise<
    { status: "published" } | { status: "superseded" } | { status: "not-ready" }
  >;
  batchSize?: number;
  claimTtlSeconds?: number;
  baseBackoffSeconds?: number;
  maxBackoffSeconds?: number;
}

export interface CheckRunOutboxBatchResult {
  claimed: number;
  delivered: number;
  retried: number;
  stale: number;
}

interface ClaimedRow {
  id: string | number;
  job_id: string;
  event_type: string;
  attempts: number;
  claim_token: string;
  repository: string;
  pull_request_number: number;
  head_sha: string;
  state: PipelineJob["state"];
  payload: unknown;
  created_at: Date | string;
  updated_at: Date | string;
  lease_owner?: string | null;
  lease_generation?: number | null;
}

/**
 * Claims outbox work in a short SKIP LOCKED transaction, publishes outside the
 * transaction, then acknowledges/retries only while still owning its token.
 * Expired claims are reclaimable; stale workers cannot mutate a newer claim.
 */
export class PostgresCheckRunOutbox {
  private readonly batchSize: number;
  private readonly claimTtlSeconds: number;
  private readonly baseBackoffSeconds: number;
  private readonly maxBackoffSeconds: number;

  constructor(private readonly options: PostgresCheckRunOutboxOptions) {
    if (!options?.pool || typeof options.pool.connect !== "function" ||
        !options.publisher || typeof options.publisher.publish !== "function" ||
        !options.contextResolver || typeof options.contextResolver.resolve !== "function") {
      throw new TypeError("pool, publisher and trusted context resolver are required");
    }
    this.batchSize = bounded(options.batchSize ?? 10, 1, 100, "batchSize");
    this.claimTtlSeconds = bounded(options.claimTtlSeconds ?? 120, 15, 3600, "claimTtlSeconds");
    this.baseBackoffSeconds = bounded(options.baseBackoffSeconds ?? 5, 1, 3600, "baseBackoffSeconds");
    this.maxBackoffSeconds = bounded(options.maxBackoffSeconds ?? 900, this.baseBackoffSeconds, 86400, "maxBackoffSeconds");
  }

  async processBatch(): Promise<CheckRunOutboxBatchResult> {
    const records = await this.claim();
    const result: CheckRunOutboxBatchResult = {
      claimed: records.length, delivered: 0, retried: 0, stale: 0
    };
    for (const record of records) {
      try {
        const context = await this.options.contextResolver.resolve(record);
        if (!context) {
          // The PR/installation no longer resolves. Do not silently mark delivered:
          // retry with bounded backoff so an operator can inspect the durable event.
          await this.retry(record, "publication_context_unavailable");
          result.retried++;
          continue;
        }
        if (record.eventType === "job_queued") {
          // A delayed queued event must never regress a job that has already
          // started or completed. The durable row is authoritative at claim time.
          if (record.job.state !== "queued") {
            await this.acknowledge(record);
            result.delivered++;
            result.stale++;
            continue;
          }
          if (context.currentHeadSha.toLowerCase() !== record.job.headSha.toLowerCase()) {
            // The PR advanced before the initial check could be published.
            await this.acknowledge(record);
            result.delivered++;
            result.stale++;
            continue;
          }
          await this.options.publisher.publish({
            job: record.job,
            installationId: context.installationId,
            repositoryId: context.repositoryId,
            currentHeadSha: context.currentHeadSha,
            now: context.now
          });
          await this.acknowledge(record);
          result.delivered++;
          continue;
        }

        if (record.eventType === "job_running") {
          if (record.job.state !== "running" || !record.workerId || !record.leaseGeneration ||
              record.job.leaseOwner !== record.workerId ||
              record.job.leaseGeneration !== record.leaseGeneration) {
            await this.acknowledge(record);
            result.delivered++;
            result.stale++;
            continue;
          }
          if (context.currentHeadSha.toLowerCase() !== record.job.headSha.toLowerCase()) {
            await this.acknowledge(record);
            result.delivered++;
            result.stale++;
            continue;
          }
          await this.options.publisher.publish({
            job: record.job,
            installationId: context.installationId,
            repositoryId: context.repositoryId,
            currentHeadSha: context.currentHeadSha,
            now: context.now,
            workerId: record.workerId,
            leaseGeneration: record.leaseGeneration
          });
          await this.acknowledge(record);
          result.delivered++;
          continue;
        }

        if (record.eventType === "job_cancelled") {
          if (record.job.state !== "cancelled") {
            await this.acknowledge(record); result.delivered++; result.stale++; continue;
          }
          await this.options.publisher.publish({
            job: record.job, installationId: context.installationId,
            repositoryId: context.repositoryId, currentHeadSha: context.currentHeadSha,
            now: context.now, workerId: record.workerId, leaseGeneration: record.leaseGeneration,
            terminalReason: "job_cancelled"
          });
          await this.acknowledge(record); result.delivered++;
          if (context.currentHeadSha.toLowerCase() !== record.job.headSha.toLowerCase()) result.stale++;
          continue;
        }

        if (record.eventType === "quality_gate_terminal") {
          if (!record.workerId || !record.leaseGeneration || !this.options.finalizeQualityGate) {
            throw new Error("Terminal Quality Gate outbox event has no configured finalizer");
          }
          const finalized = await this.options.finalizeQualityGate({
            jobId: record.job.id,
            workerId: record.workerId,
            leaseGeneration: record.leaseGeneration
          });
          if (finalized.status === "not-ready") {
            await this.retry(record, "quality_gate_result_not_ready");
            result.retried++;
            continue;
          }
          if (finalized.status !== "published" && finalized.status !== "superseded") {
            throw new TypeError("Quality Gate finalizer returned an invalid status");
          }
          await this.acknowledge(record);
          result.delivered++;
          if (finalized.status === "superseded") result.stale++;
          continue;
        }

        if (context.currentHeadSha.toLowerCase() !== record.job.headSha.toLowerCase()) {
          // Superseded PR head is a terminal no-op: publisher would intentionally
          // produce a cancelled Check Run for the old SHA, not mutate the new head.
          await this.options.publisher.publish({
            job: record.job,
            installationId: context.installationId,
            repositoryId: context.repositoryId,
            currentHeadSha: context.currentHeadSha,
            now: context.now,
            terminalReason: "lease_expired"
          });
          await this.acknowledge(record);
          result.delivered++;
          result.stale++;
          continue;
        }
        await this.options.publisher.publish({
          job: record.job,
          installationId: context.installationId,
          repositoryId: context.repositoryId,
          currentHeadSha: context.currentHeadSha,
          now: context.now,
          terminalReason: "lease_expired"
        });
        await this.acknowledge(record);
        result.delivered++;
      } catch {
        await this.retry(record, "check_run_publication_failed");
        result.retried++;
      }
    }
    return result;
  }

  private async claim(): Promise<CheckRunOutboxRecord[]> {
    const client = await this.options.pool.connect();
    let open = false;
    try {
      await client.query("BEGIN");
      open = true;
      const result = await client.query<ClaimedRow>(
        `WITH candidates AS (
           SELECT outbox.id
           FROM uci_cd_check_run_outbox AS outbox
           WHERE outbox.delivered_at IS NULL
             AND outbox.available_at <= clock_timestamp()
             AND (outbox.locked_until IS NULL OR outbox.locked_until <= clock_timestamp())
           ORDER BY outbox.available_at, outbox.id
           FOR UPDATE OF outbox SKIP LOCKED
           LIMIT $1
         )
         UPDATE uci_cd_check_run_outbox AS outbox
         SET claim_token = gen_random_uuid(),
             locked_at = clock_timestamp(),
             locked_until = clock_timestamp() + ($2::integer * interval '1 second'),
             attempts = outbox.attempts + 1
         FROM candidates, uci_cd_jobs AS job
         WHERE outbox.id = candidates.id AND job.id = outbox.job_id
         RETURNING outbox.id, outbox.job_id, outbox.event_type, outbox.attempts,
           outbox.claim_token, outbox.payload, job.repository, job.pull_request_number,
           job.head_sha, job.state, job.created_at, job.updated_at,
           job.lease_owner, job.lease_generation`,
        [this.batchSize, this.claimTtlSeconds]
      );
      // Validate and materialize every claimed row before committing the
      // claim. A malformed payload must roll back the claim rather than leave
      // an unusable row locked until its TTL expires.
      const records = result.rows.map(row => {
        const eventType = row.event_type;
        const payload = typeof row.payload === "string" ? JSON.parse(row.payload) : row.payload;
        if ((eventType !== "job_queued" && eventType !== "job_running" && eventType !== "job_cancelled" && eventType !== "lease_expired" && eventType !== "quality_gate_terminal") ||
            (eventType === "job_running" && (row.state !== "running" ||
              typeof (payload as Record<string, unknown>).workerId !== "string" ||
              !(payload as Record<string, unknown>).workerId ||
              !Number.isSafeInteger((payload as Record<string, unknown>).leaseGeneration) ||
              Number((payload as Record<string, unknown>).leaseGeneration) < 1)) ||
            (eventType === "lease_expired" && row.state !== "failure") ||
            (eventType === "job_cancelled" && row.state !== "cancelled") ||
            (eventType === "quality_gate_terminal" && row.state !== "success" && row.state !== "failure") ||
            !Number.isSafeInteger(Number(row.id)) || !Number.isSafeInteger(row.attempts) ||
            !/^[a-f0-9]{40}$/i.test(row.head_sha) || !row.claim_token ||
            !payload || typeof payload !== "object" || Array.isArray(payload)) {
          throw new TypeError("Claimed Check Run outbox row is malformed");
        }
        const workerId = (payload as Record<string, unknown>).workerId;
        const leaseGeneration = (payload as Record<string, unknown>).leaseGeneration;
        const typedEventType = eventType as CheckRunOutboxRecord["eventType"];
        return {
          id: Number(row.id),
          jobId: row.job_id,
          eventType: typedEventType,
          ...((eventType === "quality_gate_terminal" || eventType === "job_running" || eventType === "job_cancelled") && typeof workerId === "string" &&
              workerId.trim() && workerId.length <= 128
            ? { workerId }
            : {}),
          ...((eventType === "quality_gate_terminal" || eventType === "job_running" || eventType === "job_cancelled") &&
              Number.isSafeInteger(leaseGeneration) && Number(leaseGeneration) >= 1
            ? { leaseGeneration: Number(leaseGeneration) }
            : {}),
          attempts: row.attempts,
          claimToken: row.claim_token,
          job: {
            id: row.job_id,
            repository: row.repository,
            pullRequestNumber: row.pull_request_number,
            headSha: row.head_sha,
            state: row.state,
            createdAt: new Date(row.created_at).toISOString(),
            updatedAt: new Date(row.updated_at).toISOString(),
            ...(row.lease_owner == null ? {} : { leaseOwner: row.lease_owner }),
            ...(row.lease_generation == null ? {} : { leaseGeneration: Number(row.lease_generation) })
          }
        };
      });
      await client.query("COMMIT");
      open = false;
      return records;
    } catch (error) {
      if (open) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  private async acknowledge(record: CheckRunOutboxRecord): Promise<void> {
    const client = await this.options.pool.connect();
    try {
      const updated = await client.query(
        `UPDATE uci_cd_check_run_outbox
         SET delivered_at = clock_timestamp(), locked_at = NULL,
             locked_until = NULL, claim_token = NULL, last_error_code = NULL
         WHERE id = $1 AND claim_token = $2 AND delivered_at IS NULL`,
        [record.id, record.claimToken]
      );
      if (updated.rowCount !== 1) throw new Error("Outbox claim was lost before acknowledgement");
    } finally {
      client.release();
    }
  }

  private async retry(record: CheckRunOutboxRecord, errorCode: string): Promise<void> {
    const exponent = Math.min(Math.max(record.attempts - 1, 0), 30);
    const delay = Math.min(this.maxBackoffSeconds, this.baseBackoffSeconds * (2 ** exponent));
    const client = await this.options.pool.connect();
    try {
      const updated = await client.query(
        `UPDATE uci_cd_check_run_outbox
         SET available_at = clock_timestamp() + ($3::integer * interval '1 second'),
             locked_at = NULL, locked_until = NULL, claim_token = NULL,
             last_error_code = $4
         WHERE id = $1 AND claim_token = $2 AND delivered_at IS NULL`,
        [record.id, record.claimToken, delay, errorCode]
      );
      if (updated.rowCount !== 1) {
        // A newer claim owns the row. Never overwrite its lease or retry schedule.
        return;
      }
    } finally {
      client.release();
    }
  }
}

function bounded(value: number, min: number, max: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new TypeError(name + " is outside its allowed bounds");
  }
  return value;
}
