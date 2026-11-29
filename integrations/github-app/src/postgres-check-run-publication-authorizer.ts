import type { CheckRunPublicationAuthorizer } from "./check-run-publisher.js";
import type { PipelineJob } from "./orchestration.js";
import type { PgPoolLike } from "./postgres-store.js";

interface PublicationJobRow {
  repository: string;
  pull_request_number: number | string;
  head_sha: string;
  state: string;
  installation_id: number | string | null;
  repository_id: number | string | null;
  lease_owner: string | null;
  lease_generation: number | string;
  lease_expires_at: string | Date | null;
}

/**
 * Durable publication authorization. Queued publication is allowed only for
 * the exact queued job inserted by authenticated ingestion. Running updates
 * require the live lease/fencing token. Terminal updates require the persisted
 * terminal state and the same fencing generation after lease completion.
 */
export class PostgresCheckRunPublicationAuthorizer implements CheckRunPublicationAuthorizer {
  constructor(private readonly pool: PgPoolLike) {}

  async canPublish(input: {
    job: PipelineJob;
    intent: "queued" | "running" | "terminal";
    workerId?: string;
    leaseGeneration?: number;
    now: string;
  }): Promise<boolean> {
    if (!validJobIdentity(input.job) || !Number.isFinite(Date.parse(input.now))) return false;
    if (input.intent === "queued" &&
        (input.job.state !== "queued" || input.workerId !== undefined || input.leaseGeneration !== undefined)) {
      return false;
    }
    if (input.intent === "running" &&
        (input.job.state !== "running" || !validWorkerLease(input.workerId, input.leaseGeneration))) {
      return false;
    }
    if (input.intent === "terminal" &&
        (!isTerminalState(input.job.state) || !validWorkerLease(input.workerId, input.leaseGeneration))) {
      return false;
    }

    const client = await this.pool.connect();
    try {
      const result = await client.query<PublicationJobRow>(
        `SELECT repository, pull_request_number, head_sha, state,
                installation_id, repository_id, lease_owner,
                lease_generation, lease_expires_at
         FROM uci_cd_jobs
         WHERE id = $1`,
        [input.job.id]
      );
      const row = result.rows[0];
      if (!row) return false;
      if (
        row.repository.toLowerCase() !== input.job.repository.toLowerCase() ||
        Number(row.pull_request_number) !== input.job.pullRequestNumber ||
        row.head_sha.toLowerCase() !== input.job.headSha.toLowerCase() ||
        Number(row.installation_id) !== input.job.installationId ||
        Number(row.repository_id) !== input.job.repositoryId
      ) return false;

      if (input.intent === "queued") {
        return row.state === "queued" && row.lease_owner == null;
      }
      if (Number(row.lease_generation) !== input.leaseGeneration) return false;
      if (input.intent === "running") {
        const expiry = row.lease_expires_at == null
          ? Number.NaN
          : new Date(row.lease_expires_at).getTime();
        return row.state === "running" &&
          row.lease_owner === input.workerId &&
          Number.isFinite(expiry) && expiry > Date.parse(input.now);
      }
      return row.state === input.job.state && row.lease_owner == null;
    } finally {
      client.release();
    }
  }
}

function validJobIdentity(job: PipelineJob): boolean {
  return !!job && typeof job.id === "string" && job.id.trim().length > 0 &&
    typeof job.repository === "string" && job.repository.trim().length > 0 &&
    Number.isSafeInteger(job.pullRequestNumber) && job.pullRequestNumber > 0 &&
    typeof job.headSha === "string" && /^[a-f0-9]{40}$/i.test(job.headSha) &&
    Number.isSafeInteger(job.installationId) && Number(job.installationId) > 0 &&
    Number.isSafeInteger(job.repositoryId) && Number(job.repositoryId) > 0;
}
function validWorkerLease(workerId: string | undefined, generation: number | undefined): boolean {
  return typeof workerId === "string" && workerId.trim().length > 0 &&
    Number.isSafeInteger(generation) && Number(generation) > 0;
}
function isTerminalState(state: string): boolean {
  return state === "success" || state === "failure" || state === "cancelled";
}
