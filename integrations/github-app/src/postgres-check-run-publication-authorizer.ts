import type { CheckRunPublicationAuthorizer } from "./check-run-publisher.js";
import type { PgPoolLike } from "./postgres-store.js";

interface PublicationStateRow {
  state: string;
  lease_owner: string | null;
  lease_generation: string | number;
  lease_expires_at: string | Date | null;
}

/** Revalidates queued publication or the current worker fencing token against PostgreSQL. */
export class PostgresCheckRunPublicationAuthorizer implements CheckRunPublicationAuthorizer {
  constructor(private readonly pool: PgPoolLike) {
    if (!pool || typeof pool.connect !== "function") {
      throw new TypeError("PostgreSQL pool is required");
    }
  }

  async canPublish(input: Parameters<CheckRunPublicationAuthorizer["canPublish"]>[0]): Promise<boolean> {
    if (!input.job || typeof input.job.id !== "string" || !input.job.id.trim() ||
        typeof input.job.repository !== "string" || !input.job.repository.trim() ||
        !Number.isSafeInteger(input.job.pullRequestNumber) || input.job.pullRequestNumber <= 0 ||
        !/^[a-f0-9]{40}$/i.test(input.job.headSha) ||
        !Number.isFinite(Date.parse(input.now))) return false;

    if (input.intent === "queued") {
      if (input.workerId !== undefined || input.leaseGeneration !== undefined) return false;
    } else if (typeof input.workerId !== "string" || !input.workerId.trim() ||
               !Number.isSafeInteger(input.leaseGeneration) || input.leaseGeneration! < 1) {
      return false;
    }

    const client = await this.pool.connect();
    try {
      const result = await client.query<PublicationStateRow>(
        "SELECT state, lease_owner, lease_generation, lease_expires_at " +
        "FROM uci_cd_jobs WHERE id = $1 AND repository = $2 " +
        "AND pull_request_number = $3 AND head_sha = $4",
        [input.job.id, input.job.repository, input.job.pullRequestNumber, input.job.headSha]
      );
      const row = result.rows[0];
      if (!row) return false;

      if (input.intent === "queued") {
        return input.job.state === "queued" && row.state === "queued" &&
          row.lease_owner == null && row.lease_expires_at == null;
      }

      const generation = Number(row.lease_generation);
      if (!Number.isSafeInteger(generation) || generation !== input.leaseGeneration) return false;

      if (input.intent === "running") {
        if (input.job.state !== "running") return false;
        const expiresAt = row.lease_expires_at instanceof Date
          ? row.lease_expires_at.getTime()
          : Date.parse(String(row.lease_expires_at ?? ""));
        return row.state === "running" &&
          row.lease_owner === input.workerId &&
          Number.isFinite(expiresAt) &&
          expiresAt > Date.parse(input.now);
      }

      return ["success", "failure", "cancelled"].includes(input.job.state) &&
        row.state === input.job.state &&
        row.lease_owner == null && row.lease_expires_at == null;
    } finally {
      client.release();
    }
  }
}
