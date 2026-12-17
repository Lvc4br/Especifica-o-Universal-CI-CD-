import { createHash } from "node:crypto";
import type { PipelineJob } from "./orchestration.js";
import type { PgPoolLike } from "./postgres-store.js";
import type { TrustedQualityGateArtifact } from "./quality-gate-artifact.js";

export interface LeasedPipelineJob extends PipelineJob {
  leaseOwner: string;
  leaseExpiresAt: string;
  leaseGeneration: number;
  attemptCount: number;
}

export interface JobLeaseStore {
  getActiveLease(input: {
    jobId: string;
    workerId: string;
    leaseGeneration: number;
    now: string;
  }): Promise<LeasedPipelineJob | undefined>;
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
  persistQualityGateArtifactAndComplete(input: {
    jobId: string;
    workerId: string;
    leaseGeneration: number;
    now: string;
    state: "success" | "failure";
    artifact: TrustedQualityGateArtifact;
  }): Promise<"accepted" | "duplicate" | "stale">;
  persistQualityGateArtifactAndCompleteWithNonce(input: {
    jobId: string;
    workerId: string;
    leaseGeneration: number;
    now: string;
    state: "success" | "failure";
    nonce: string;
    nonceExpiresAt: string;
    artifact: TrustedQualityGateArtifact;
  }): Promise<"accepted" | "duplicate" | "stale" | "replay">;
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

  async getActiveLease(input: {
    jobId: string;
    workerId: string;
    leaseGeneration: number;
    now: string;
  }): Promise<LeasedPipelineJob | undefined> {
    validateLeaseIdentity(input.jobId, input.workerId, input.leaseGeneration, input.now);
    const result = await this.poolQueryRows(
      `SELECT *
       FROM uci_cd_jobs
       WHERE id = $1
         AND state = 'running'
         AND lease_owner = $2
         AND lease_generation = $3
         AND lease_expires_at > clock_timestamp()`,
      [input.jobId, input.workerId, input.leaseGeneration]
    );
    return result.rows[0] ? rowToLeasedJob(result.rows[0]) : undefined;
  }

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
             updated_at = clock_timestamp()
         WHERE state = 'running'
           AND lease_expires_at <= clock_timestamp()
           AND attempt_count >= $1`,
        [input.maxAttempts]
      );

      const result = await client.query<Record<string, unknown>>(
        `WITH candidate AS (
           SELECT id
           FROM uci_cd_jobs
           WHERE attempt_count < $3
             AND (
               state = 'queued'
               OR (state = 'running' AND lease_expires_at <= clock_timestamp())
             )
           ORDER BY created_at ASC, id ASC
           FOR UPDATE SKIP LOCKED
           LIMIT 1
         )
         UPDATE uci_cd_jobs AS job
         SET state = 'running',
             lease_owner = $1,
             lease_expires_at = clock_timestamp() + ($2 * INTERVAL '1 second'),
             lease_generation = job.lease_generation + 1,
             attempt_count = job.attempt_count + 1,
             last_error_code = CASE
               WHEN job.state = 'running' THEN 'lease_expired'
               ELSE job.last_error_code
             END,
             updated_at = clock_timestamp()
         FROM candidate
         WHERE job.id = candidate.id
         RETURNING job.*`,
        [input.workerId, input.leaseDurationSeconds, input.maxAttempts]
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
       SET lease_expires_at = clock_timestamp() + ($1 * INTERVAL '1 second'),
           updated_at = clock_timestamp()
       WHERE id = $2
         AND state = 'running'
         AND lease_owner = $3
         AND lease_generation = $4
         AND lease_expires_at > clock_timestamp()`,
      [input.leaseDurationSeconds, input.jobId, input.workerId, input.leaseGeneration]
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
    if (input.state !== "cancelled") {
      const result = await this.poolQuery(
        `UPDATE uci_cd_jobs
         SET state = $1, lease_owner = NULL, lease_expires_at = NULL,
             last_error_code = $2, updated_at = clock_timestamp()
         WHERE id = $3 AND state = 'running' AND lease_owner = $4
           AND lease_generation = $5 AND lease_expires_at > clock_timestamp()`,
        [input.state, input.errorCode ?? null, input.jobId, input.workerId, input.leaseGeneration]
      );
      return result.rowCount === 1;
    }
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      transactionOpen = true;
      const completed = await client.query(
        `UPDATE uci_cd_jobs
         SET state = 'cancelled', lease_owner = NULL, lease_expires_at = NULL,
             last_error_code = $1, updated_at = clock_timestamp()
         WHERE id = $2 AND state = 'running' AND lease_owner = $3
           AND lease_generation = $4 AND lease_expires_at > clock_timestamp()`,
        [input.errorCode ?? null, input.jobId, input.workerId, input.leaseGeneration]
      );
      if (completed.rowCount !== 1) {
        await client.query("ROLLBACK"); transactionOpen = false; return false;
      }
      await client.query(
        `INSERT INTO uci_cd_check_run_outbox
           (job_id, event_type, payload, created_at, available_at)
         VALUES ($1, 'job_cancelled', $2::jsonb, clock_timestamp(), clock_timestamp())
         ON CONFLICT (job_id, event_type) DO NOTHING`,
        [input.jobId, JSON.stringify({ workerId: input.workerId, leaseGeneration: input.leaseGeneration })]
      );
      await client.query("COMMIT"); transactionOpen = false; return true;
    } catch (error) {
      if (transactionOpen) { try { await client.query("ROLLBACK"); } catch { /* preserve original error */ } }
      throw error;
    } finally { client.release(); }
  }


  /**
   * Atomically stores a validated trusted artifact and completes its exact
   * active lease. The artifact's SHA-256 is calculated by this adapter.
   * A byte-identical retry for the same fenced attempt is idempotent.
   */
  async persistQualityGateArtifactAndComplete(input: {
    jobId: string;
    workerId: string;
    leaseGeneration: number;
    now: string;
    state: "success" | "failure";
    artifact: TrustedQualityGateArtifact;
  }): Promise<"accepted" | "duplicate" | "stale"> {
    validateLeaseIdentity(input.jobId, input.workerId, input.leaseGeneration, input.now);
    if (input.state !== "success" && input.state !== "failure") {
      throw new TypeError("state must be success or failure");
    }
    const artifact = input.artifact;
    if (!artifact || typeof artifact !== "object" ||
        artifact.provenance?.jobId !== input.jobId ||
        artifact.provenance?.leaseOwner !== input.workerId ||
        artifact.provenance?.leaseGeneration !== input.leaseGeneration ||
        artifact.gate?.passed !== (input.state === "success")) {
      throw new TypeError("artifact provenance and gate decision must match the completion request");
    }
    const serialized = JSON.stringify(artifact);
    if (typeof serialized !== "string" || Buffer.byteLength(serialized, "utf8") > 5 * 1024 * 1024) {
      throw new RangeError("artifact exceeds the 5 MiB limit");
    }
    const digest = createHash("sha256").update(serialized, "utf8").digest("hex");
    const client = await this.pool.connect();
    let transactionOpen = false;

    try {
      await client.query("BEGIN");
      transactionOpen = true;

      const existing = await client.query<{
        lease_owner: string;
        terminal_state: string;
        artifact_sha256: string;
      }>(
        `SELECT lease_owner, terminal_state, artifact_sha256
         FROM uci_cd_quality_gate_artifacts
         WHERE job_id = $1 AND lease_generation = $2
         FOR UPDATE`,
        [input.jobId, input.leaseGeneration]
      );
      if (existing.rows.length > 0) {
        const row = existing.rows[0];
        if (row.lease_owner === input.workerId &&
            row.terminal_state === input.state &&
            row.artifact_sha256 === digest) {
          await client.query("COMMIT");
          transactionOpen = false;
          return "duplicate";
        }
        throw new Error("A different artifact is already committed for this job lease");
      }

      const completed = await client.query(
        `UPDATE uci_cd_jobs
         SET state = $1,
             lease_owner = NULL,
             lease_expires_at = NULL,
             last_error_code = NULL,
             updated_at = clock_timestamp()
         WHERE id = $2
           AND state = 'running'
           AND lease_owner = $3
           AND lease_generation = $4
           AND lease_expires_at > clock_timestamp()
           AND repository = $5
           AND pull_request_number = $6
           AND lower(head_sha) = lower($7)`,
        [
          input.state,
          input.jobId,
          input.workerId,
          input.leaseGeneration,
          artifact.provenance.repository,
          artifact.provenance.pullRequestNumber,
          artifact.provenance.headSha
        ]
      );
      if (completed.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        return "stale";
      }

      await client.query(
        `INSERT INTO uci_cd_quality_gate_artifacts
           (job_id, lease_generation, lease_owner, run_id, terminal_state,
            artifact_sha256, artifact, received_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, clock_timestamp())`,
        [
          input.jobId,
          input.leaseGeneration,
          input.workerId,
          artifact.provenance.runId,
          input.state,
          digest,
          serialized
        ]
      );

      // Publication intent is committed atomically with the trusted artifact
      // and terminal job state. The outbox consumer can retry GitHub failures
      // without asking the worker to resubmit or rerun the Quality Gate.
      await client.query(
        `INSERT INTO uci_cd_check_run_outbox
           (job_id, event_type, payload, created_at, available_at)
         VALUES ($1, 'quality_gate_terminal', $2::jsonb,
                 clock_timestamp(), clock_timestamp())
         ON CONFLICT (job_id, event_type) DO NOTHING`,
        [input.jobId, JSON.stringify({
          workerId: input.workerId,
          leaseGeneration: input.leaseGeneration
        })]
      );

      await client.query("COMMIT");
      transactionOpen = false;
      return "accepted";
    } catch (error) {
      if (transactionOpen) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * Atomically consumes a verified worker nonce, persists the trusted artifact
   * and completes the exact active lease. A stale lease rolls back the nonce
   * too, allowing a valid worker to retry with a fresh request after recovery.
   * The caller must verify the HMAC over raw bytes and validate the artifact
   * before invoking this method.
   */
  async persistQualityGateArtifactAndCompleteWithNonce(input: {
    jobId: string;
    workerId: string;
    leaseGeneration: number;
    now: string;
    state: "success" | "failure";
    nonce: string;
    nonceExpiresAt: string;
    artifact: TrustedQualityGateArtifact;
  }): Promise<"accepted" | "duplicate" | "stale" | "replay"> {
    validateLeaseIdentity(input.jobId, input.workerId, input.leaseGeneration, input.now);
    if (input.state !== "success" && input.state !== "failure") {
      throw new TypeError("state must be success or failure");
    }
    if (!/^[a-f0-9]{32,128}$/i.test(input.nonce)) throw new TypeError("nonce is malformed");
    const nonceExpiry = Date.parse(input.nonceExpiresAt);
    const nowMs = Date.parse(input.now);
    if (!Number.isFinite(nonceExpiry) || nonceExpiry <= nowMs ||
        nonceExpiry - nowMs > 60 * 60 * 1000) {
      throw new TypeError("nonceExpiresAt must be within one hour after now");
    }
    const artifact = input.artifact;
    if (!artifact || typeof artifact !== "object" ||
        artifact.provenance?.jobId !== input.jobId ||
        artifact.provenance?.leaseOwner !== input.workerId ||
        artifact.provenance?.leaseGeneration !== input.leaseGeneration ||
        artifact.gate?.passed !== (input.state === "success")) {
      throw new TypeError("artifact provenance and gate decision must match the completion request");
    }
    const serialized = JSON.stringify(artifact);
    if (typeof serialized !== "string" || Buffer.byteLength(serialized, "utf8") > 5 * 1024 * 1024) {
      throw new RangeError("artifact exceeds the 5 MiB limit");
    }
    const digest = createHash("sha256").update(serialized, "utf8").digest("hex");
    const client = await this.pool.connect();
    let transactionOpen = false;

    try {
      await client.query("BEGIN");
      transactionOpen = true;

      await client.query(
        `DELETE FROM uci_cd_worker_nonces
         WHERE worker_id = $1 AND nonce = $2 AND expires_at <= clock_timestamp()`,
        [input.workerId, input.nonce]
      );
      const nonceInsert = await client.query<{ worker_id: string }>(
        `INSERT INTO uci_cd_worker_nonces (worker_id, nonce, expires_at)
         SELECT $1, $2, $3
         WHERE $3::timestamptz > clock_timestamp()
         ON CONFLICT (worker_id, nonce) DO NOTHING
         RETURNING worker_id`,
        [input.workerId, input.nonce, new Date(nonceExpiry).toISOString()]
      );
      if (nonceInsert.rows.length !== 1) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        return "replay";
      }

      // Serialize concurrent submissions for this job before checking
      // artifact idempotency. A second fresh-nonce retry then observes the
      // first committed artifact instead of incorrectly returning stale.
      await client.query(
        `SELECT id FROM uci_cd_jobs WHERE id = $1 FOR UPDATE`,
        [input.jobId]
      );

      const existing = await client.query<{
        lease_owner: string;
        terminal_state: string;
        artifact_sha256: string;
      }>(
        `SELECT lease_owner, terminal_state, artifact_sha256
         FROM uci_cd_quality_gate_artifacts
         WHERE job_id = $1 AND lease_generation = $2
         FOR UPDATE`,
        [input.jobId, input.leaseGeneration]
      );
      if (existing.rows.length > 0) {
        const row = existing.rows[0];
        if (row.lease_owner === input.workerId &&
            row.terminal_state === input.state &&
            row.artifact_sha256 === digest) {
          await client.query("COMMIT");
          transactionOpen = false;
          return "duplicate";
        }
        throw new Error("A different artifact is already committed for this job lease");
      }

      const completed = await client.query(
        `UPDATE uci_cd_jobs
         SET state = $1,
             lease_owner = NULL,
             lease_expires_at = NULL,
             last_error_code = NULL,
             updated_at = clock_timestamp()
         WHERE id = $2
           AND state = 'running'
           AND lease_owner = $3
           AND lease_generation = $4
           AND lease_expires_at > clock_timestamp()
           AND repository = $5
           AND pull_request_number = $6
           AND lower(head_sha) = lower($7)`,
        [
          input.state,
          input.jobId,
          input.workerId,
          input.leaseGeneration,
          artifact.provenance.repository,
          artifact.provenance.pullRequestNumber,
          artifact.provenance.headSha
        ]
      );
      if (completed.rowCount !== 1) {
        await client.query("ROLLBACK");
        transactionOpen = false;
        return "stale";
      }

      await client.query(
        `INSERT INTO uci_cd_quality_gate_artifacts
           (job_id, lease_generation, lease_owner, run_id, terminal_state,
            artifact_sha256, artifact, received_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, clock_timestamp())`,
        [
          input.jobId,
          input.leaseGeneration,
          input.workerId,
          artifact.provenance.runId,
          input.state,
          digest,
          serialized
        ]
      );

      // Keep the authenticated worker ingress and publication intent atomic.
      await client.query(
        `INSERT INTO uci_cd_check_run_outbox
           (job_id, event_type, payload, created_at, available_at)
         VALUES ($1, 'quality_gate_terminal', $2::jsonb,
                 clock_timestamp(), clock_timestamp())
         ON CONFLICT (job_id, event_type) DO NOTHING`,
        [input.jobId, JSON.stringify({
          workerId: input.workerId,
          leaseGeneration: input.leaseGeneration
        })]
      );

      await client.query("COMMIT");
      transactionOpen = false;
      return "accepted";
    } catch (error) {
      if (transactionOpen) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
      }
      throw error;
    } finally {
      client.release();
    }
  }

  private async poolQueryRows(
    sql: string,
    values: readonly unknown[]
  ): Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }> {
    const client = await this.pool.connect();
    try {
      return await client.query<Record<string, unknown>>(sql, values);
    } finally {
      client.release();
    }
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
