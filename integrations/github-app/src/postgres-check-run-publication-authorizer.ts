import type { PipelineJob } from "./orchestration.js";
import type { PgPoolLike } from "./postgres-store.js";
import type { CheckRunPublicationAuthorizer } from "./check-run-publisher.js";

/**
 * PostgreSQL-backed authorization for Check Run lifecycle updates.
 * Queued publication is accepted only for a still-queued matching job.
 * Running publication requires the live fenced lease. Terminal publication
 * requires a committed artifact from the same worker and lease generation.
 */
export class PostgresCheckRunPublicationAuthorizer implements CheckRunPublicationAuthorizer {
  constructor(private readonly pool: PgPoolLike) {}

  async canPublish(input: {
    job: PipelineJob;
    intent: "queued" | "running" | "terminal";
    workerId?: string;
    leaseGeneration?: number;
    terminalReason?: "lease_expired" | "job_cancelled";
    now: string;
  }): Promise<boolean> {
    if (!input || !input.job || !/^[a-f0-9]{40}$/i.test(input.job.headSha) ||
        !Number.isFinite(Date.parse(input.now))) return false;
    const operationalLeaseExpiry =
      input.intent === "terminal" && input.terminalReason === "lease_expired";
    if (input.intent !== "queued" && !operationalLeaseExpiry &&
        (typeof input.workerId !== "string" || !input.workerId.trim() ||
         !Number.isSafeInteger(input.leaseGeneration) || Number(input.leaseGeneration) < 1)) {
      return false;
    }

    const client = await this.pool.connect();
    try {
      if (input.intent === "queued") {
        const result = await client.query<{ id: string }>(
          `SELECT id FROM uci_cd_jobs
           WHERE id = $1 AND repository = $2 AND pull_request_number = $3
             AND lower(head_sha) = lower($4) AND state = 'queued'
           LIMIT 1`,
          [input.job.id, input.job.repository, input.job.pullRequestNumber, input.job.headSha]
        );
        return result.rows.length === 1;
      }

      if (input.intent === "terminal" && input.terminalReason === "job_cancelled") {
        if (input.job.state !== "cancelled") return false;
        const result = await client.query<{ id: string }>(
          `SELECT id FROM uci_cd_jobs
           WHERE id = $1 AND repository = $2 AND pull_request_number = $3
             AND lower(head_sha) = lower($4) AND state = 'cancelled'
             AND lease_owner IS NULL AND lease_expires_at IS NULL LIMIT 1`,
          [input.job.id, input.job.repository, input.job.pullRequestNumber, input.job.headSha]
        );
        return result.rows.length === 1;
      }

      if (input.intent === "terminal" && input.terminalReason === "lease_expired") {
        if (input.job.state !== "failure") return false;
        const result = await client.query<{ id: string }>(
          `SELECT id FROM uci_cd_jobs
           WHERE id = $1 AND repository = $2 AND pull_request_number = $3
             AND lower(head_sha) = lower($4) AND state = 'failure'
             AND last_error_code = 'lease_expired'
             AND lease_owner IS NULL AND lease_expires_at IS NULL
             AND attempt_count > 0
           LIMIT 1`,
          [input.job.id, input.job.repository, input.job.pullRequestNumber, input.job.headSha]
        );
        return result.rows.length === 1;
      }

      if (input.intent === "running") {
        const result = await client.query<{ id: string }>(
          `SELECT id FROM uci_cd_jobs
           WHERE id = $1 AND repository = $2 AND pull_request_number = $3
             AND lower(head_sha) = lower($4) AND state = 'running'
             AND lease_owner = $5 AND lease_generation = $6
             AND lease_expires_at > $7::timestamptz
           LIMIT 1`,
          [input.job.id, input.job.repository, input.job.pullRequestNumber, input.job.headSha,
            input.workerId, input.leaseGeneration, input.now]
        );
        return result.rows.length === 1;
      }

      if (input.job.state !== "success" && input.job.state !== "failure") return false;
      const result = await client.query<{ id: string }>(
        `SELECT job.id
         FROM uci_cd_jobs AS job
         INNER JOIN uci_cd_quality_gate_artifacts AS artifact
           ON artifact.job_id = job.id
         WHERE job.id = $1 AND job.repository = $2
           AND job.pull_request_number = $3
           AND lower(job.head_sha) = lower($4)
           AND job.state = $5
           AND artifact.lease_owner = $6
           AND artifact.lease_generation = $7
           AND artifact.terminal_state = job.state
         LIMIT 1`,
        [input.job.id, input.job.repository, input.job.pullRequestNumber, input.job.headSha,
          input.job.state, input.workerId, input.leaseGeneration]
      );
      return result.rows.length === 1;
    } finally {
      client.release();
    }
  }
}
