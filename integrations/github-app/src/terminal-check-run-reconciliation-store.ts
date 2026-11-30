import type { PipelineJob } from "./orchestration.js";
import type { PgPoolLike } from "./postgres-store.js";

export interface PendingTerminalCheckRunJob extends PipelineJob {
  leaseGeneration: number;
  reconciliationAttempts: number;
  checkRunId?: number;
}

export interface TerminalCheckRunReconciliationStore {
  listPendingTerminalJobs(limit: number, now: string): Promise<PendingTerminalCheckRunJob[]>;
  markTerminalCheckRunPublished(input: {
    jobId: string;
    checkRunId: number;
    publishedAt: string;
  }): Promise<boolean>;
  recordTerminalCheckRunFailure(input: {
    jobId: string;
    failedAt: string;
    nextRetryAt: string;
    errorCode: string;
  }): Promise<boolean>;
}

/** PostgreSQL store for durable retry of terminal Check Run publication. */
export class PostgresTerminalCheckRunReconciliationStore implements TerminalCheckRunReconciliationStore {
  constructor(private readonly pool: PgPoolLike) {
    if (!pool || typeof pool.connect !== "function") {
      throw new TypeError("PostgreSQL pool is required");
    }
  }

  async listPendingTerminalJobs(limit: number, now: string): Promise<PendingTerminalCheckRunJob[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
      throw new TypeError("limit must be between 1 and 500");
    }
    if (!Number.isFinite(Date.parse(now))) throw new TypeError("now must be a valid timestamp");
    const client = await this.pool.connect();
    try {
      const result = await client.query<Record<string, unknown>>(
        `SELECT id, installation_id, repository_id, repository, pull_request_number, head_sha, state,
                lease_generation, check_run_id, created_at, updated_at,
                check_run_reconcile_attempts
         FROM uci_cd_jobs
         WHERE state IN ('success', 'failure', 'cancelled')
           AND installation_id IS NOT NULL
           AND repository_id IS NOT NULL
           AND (check_run_published_at IS NULL OR check_run_published_at < updated_at)
           AND (check_run_reconcile_next_at IS NULL OR check_run_reconcile_next_at <= $2)
         ORDER BY check_run_reconcile_next_at ASC NULLS FIRST, updated_at ASC, id ASC
         LIMIT $1`,
        [limit, now]
      );
      return result.rows.map(rowToPendingJob);
    } finally {
      client.release();
    }
  }

  async markTerminalCheckRunPublished(input: {
    jobId: string;
    checkRunId: number;
    publishedAt: string;
  }): Promise<boolean> {
    if (typeof input.jobId !== "string" || !input.jobId.trim()) {
      throw new TypeError("jobId is required");
    }
    if (!Number.isSafeInteger(input.checkRunId) || input.checkRunId <= 0) {
      throw new TypeError("checkRunId must be a positive safe integer");
    }
    if (!Number.isFinite(Date.parse(input.publishedAt))) {
      throw new TypeError("publishedAt must be a valid timestamp");
    }
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `UPDATE uci_cd_jobs
         SET check_run_published_at = $1,
             check_run_reconcile_next_at = NULL,
             check_run_reconcile_last_error = NULL
         WHERE id = $2
           AND check_run_id = $3
           AND state IN ('success', 'failure', 'cancelled')
           AND updated_at <= $1::timestamptz`,
        [input.publishedAt, input.jobId, input.checkRunId]
      );
      return result.rowCount === 1;
    } finally {
      client.release();
    }
  }
  async recordTerminalCheckRunFailure(input: {
    jobId: string;
    failedAt: string;
    nextRetryAt: string;
    errorCode: string;
  }): Promise<boolean> {
    if (typeof input.jobId !== "string" || !input.jobId.trim()) throw new TypeError("jobId is required");
    if (!Number.isFinite(Date.parse(input.failedAt)) || !Number.isFinite(Date.parse(input.nextRetryAt))) {
      throw new TypeError("failure timestamps must be valid");
    }
    if (!/^[a-z0-9_.-]{1,80}$/.test(input.errorCode)) throw new TypeError("errorCode must be a safe code");
    const client = await this.pool.connect();
    try {
      const result = await client.query(
        `UPDATE uci_cd_jobs
         SET check_run_reconcile_attempts = check_run_reconcile_attempts + 1,
             check_run_reconcile_next_at = $1,
             check_run_reconcile_last_error = $2
         WHERE id = $3
           AND state IN ('success', 'failure', 'cancelled')
           AND (check_run_published_at IS NULL OR check_run_published_at < updated_at)`,
        [input.nextRetryAt, input.errorCode, input.jobId]
      );
      return result.rowCount === 1;
    } finally {
      client.release();
    }
  }

}

function rowToPendingJob(row: Record<string, unknown>): PendingTerminalCheckRunJob {
  const state = row.state;
  if (state !== "success" && state !== "failure" && state !== "cancelled") {
    throw new TypeError("Pending reconciliation row has a non-terminal state");
  }
  const leaseGeneration = Number(row.lease_generation);
  const pullRequestNumber = Number(row.pull_request_number);
  const installationId = Number(row.installation_id);
  const repositoryId = Number(row.repository_id);
  const repository = String(row.repository);
  const headSha = String(row.head_sha).trim().toLowerCase();
  const id = String(row.id);
  const createdAt = new Date(String(row.created_at)).toISOString();
  const updatedAt = new Date(String(row.updated_at)).toISOString();
  const checkRunId = row.check_run_id == null ? undefined : Number(row.check_run_id);
  const reconciliationAttempts = Number(row.check_run_reconcile_attempts ?? 0);

  const expectedId = [
    installationId, repositoryId, repository.toLowerCase(),
    pullRequestNumber, headSha
  ].join(":");
  if (!id.trim() ||
      !Number.isSafeInteger(installationId) || installationId <= 0 ||
      !Number.isSafeInteger(repositoryId) || repositoryId <= 0 ||
      !/^[^/\\s]+\\/[^/\\s]+$/.test(repository) ||
      !Number.isSafeInteger(pullRequestNumber) || pullRequestNumber <= 0 ||
      !/^[a-f0-9]{40}$/.test(headSha) ||
      id !== expectedId ||
      !Number.isSafeInteger(leaseGeneration) || leaseGeneration < 1 ||
      !Number.isSafeInteger(reconciliationAttempts) || reconciliationAttempts < 0 ||
      (checkRunId !== undefined && (!Number.isSafeInteger(checkRunId) || checkRunId <= 0))) {
    throw new TypeError("Pending reconciliation row is malformed");
  }

  return {
    id, installationId, repositoryId, repository, pullRequestNumber, headSha, state,
    leaseGeneration,
    reconciliationAttempts,
    ...(checkRunId === undefined ? {} : { checkRunId }),
    createdAt, updatedAt
  };
}
