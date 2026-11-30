import type { PipelineJob } from "./orchestration.js";
import type { PgPoolLike } from "./postgres-store.js";

export interface LeasedPipelineJob extends PipelineJob {
  leaseOwner: string;
  leaseExpiresAt: string;
  leaseGeneration: number;
  attemptCount: number;
}

export interface JobLeaseStore {
  claimNextQueuedJob(input: {
    workerId: string;
    now: string;
    leaseDurationSeconds: number;
    maxAttempts: number;
  }): Promise<LeasedPipelineJob | undefined>;
  renewJobLease(input: {
    jobId: string;
    workerId: string;
    leaseGeneration: number;
    now: string;
    leaseDurationSeconds: number;
  }): Promise<boolean>;
  completeJob(input: {
    jobId: string;
    workerId: string;
    leaseGeneration: number;
    now: string;
    state: "success" | "failure" | "cancelled";
    errorCode?: string;
  }): Promise<boolean>;
}

/**
 * Durable PostgreSQL worker leases.
 *
 * lease_generation is a fencing token: every successful claim increments it.
 * A worker holding an older generation cannot renew or finish a re-leased job.
 * No job code is executed by this adapter.
 */
export class PostgresJobLeaseStore implements JobLeaseStore {
  constructor(private readonly pool: PgPoolLike) {}

  async claimNextQueuedJob(input: {
    workerId: string;
    now: string;
    leaseDurationSeconds: number;
    maxAttempts: number;
  }): Promise<LeasedPipelineJob | undefined> {
    validateWorkerInput(input.workerId, input.now, input.leaseDurationSeconds, input.maxAttempts);
    const client = await this.pool.connect();
    let transactionOpen = false;

    try {
      await client.query("BEGIN");
      transactionOpen = true;

      // Expired jobs at the retry limit become terminal before another claim.
      await client.query(
        `UPDATE uci_cd_jobs
         SET state = 'failure',
             lease_owner = NULL,
             lease_expires_at = NULL,
             last_error_code = 'lease_expired',
             updated_at = $1
         WHERE state = 'running'
           AND lease_expires_at <= $1
           AND attempt_count >= $2`,
        [input.now, input.maxAttempts]
      );

      const result = await client.query<Record<string, unknown>>(
        `WITH candidate AS (
           SELECT id
           FROM uci_cd_jobs
           WHERE attempt_count < $4
             AND installation_id IS NOT NULL
             AND repository_id IS NOT NULL
             AND (
               state = 'queued'
               OR (state = 'running' AND lease_expires_at <= $1)
             )
           ORDER BY created_at ASC, id ASC
           FOR UPDATE SKIP LOCKED
           LIMIT 1
         )
         UPDATE uci_cd_jobs AS job
         SET state = 'running',
             lease_owner = $2,
             lease_expires_at = $1::timestamptz + ($3 * INTERVAL '1 second'),
             lease_generation = job.lease_generation + 1,
             attempt_count = job.attempt_count + 1,
             last_error_code = CASE
               WHEN job.state = 'running' THEN 'lease_expired'
               ELSE job.last_error_code
             END,
             updated_at = $1
         FROM candidate
         WHERE job.id = candidate.id
         RETURNING job.*`,
        [input.now, input.workerId, input.leaseDurationSeconds, input.maxAttempts]
      );

      await client.query("COMMIT");
      transactionOpen = false;
      return result.rows[0] ? rowToLeasedJob(result.rows[0]) : undefined;
    } catch (error) {
      if (transactionOpen) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async renewJobLease(input: {
    jobId: string;
    workerId: string;
    leaseGeneration: number;
    now: string;
    leaseDurationSeconds: number;
  }): Promise<boolean> {
    validateLeaseIdentity(input.jobId, input.workerId, input.leaseGeneration, input.now);
    validateDuration(input.leaseDurationSeconds);
    const result = await this.poolQuery(
      `UPDATE uci_cd_jobs
       SET lease_expires_at = $1::timestamptz + ($2 * INTERVAL '1 second'),
           updated_at = $1
       WHERE id = $3
         AND state = 'running'
         AND lease_owner = $4
         AND lease_generation = $5
         AND lease_expires_at > $1`,
      [input.now, input.leaseDurationSeconds, input.jobId, input.workerId, input.leaseGeneration]
    );
    return result.rowCount === 1;
  }

  async completeJob(input: {
    jobId: string;
    workerId: string;
    leaseGeneration: number;
    now: string;
    state: "success" | "failure" | "cancelled";
    errorCode?: string;
  }): Promise<boolean> {
    validateLeaseIdentity(input.jobId, input.workerId, input.leaseGeneration, input.now);
    if (!["success", "failure", "cancelled"].includes(input.state)) {
      throw new TypeError("state must be terminal");
    }
    if (input.errorCode !== undefined && !/^[a-z0-9_.-]{1,80}$/.test(input.errorCode)) {
      throw new TypeError("errorCode must be a safe code identifier");
    }
    const result = await this.poolQuery(
      `UPDATE uci_cd_jobs
       SET state = $1,
           lease_owner = NULL,
           lease_expires_at = NULL,
           last_error_code = $2,
           updated_at = $3
       WHERE id = $4
         AND state = 'running'
         AND lease_owner = $5
         AND lease_generation = $6
         AND lease_expires_at > $3`,
      [input.state, input.errorCode ?? null, input.now, input.jobId, input.workerId, input.leaseGeneration]
    );
    return result.rowCount === 1;
  }

  private async poolQuery(
    sql: string,
    values: readonly unknown[]
  ): Promise<{ rowCount: number | null }> {
    const client = await this.pool.connect();
    try {
      return await client.query(sql, values);
    } finally {
      client.release();
    }
  }
}

function validateWorkerInput(
  workerId: string,
  now: string,
  leaseDurationSeconds: number,
  maxAttempts: number
): void {
  if (!workerId.trim()) throw new TypeError("workerId is required");
  if (!Number.isFinite(Date.parse(now))) throw new TypeError("now must be a valid timestamp");
  validateDuration(leaseDurationSeconds);
  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 100) {
    throw new TypeError("maxAttempts must be an integer between 1 and 100");
  }
}

function validateDuration(value: number): void {
  if (!Number.isSafeInteger(value) || value < 5 || value > 86400) {
    throw new TypeError("leaseDurationSeconds must be between 5 and 86400");
  }
}

function validateLeaseIdentity(
  jobId: string,
  workerId: string,
  leaseGeneration: number,
  now: string
): void {
  if (!jobId.trim()) throw new TypeError("jobId is required");
  if (!workerId.trim()) throw new TypeError("workerId is required");
  if (!Number.isSafeInteger(leaseGeneration) || leaseGeneration < 1) {
    throw new TypeError("leaseGeneration must be a positive safe integer");
  }
  if (!Number.isFinite(Date.parse(now))) throw new TypeError("now must be a valid timestamp");
}

function rowToLeasedJob(row: Record<string, unknown>): LeasedPipelineJob {
  return {
    id: String(row.id),
    installationId: Number(row.installation_id),
    repositoryId: Number(row.repository_id),
    repository: String(row.repository),
    pullRequestNumber: Number(row.pull_request_number),
    headSha: String(row.head_sha).trim(),
    state: "running",
    ...(row.check_run_id == null ? {} : { checkRunId: Number(row.check_run_id) }),
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
    leaseOwner: String(row.lease_owner),
    leaseExpiresAt: new Date(String(row.lease_expires_at)).toISOString(),
    leaseGeneration: Number(row.lease_generation),
    attemptCount: Number(row.attempt_count)
  };
}
