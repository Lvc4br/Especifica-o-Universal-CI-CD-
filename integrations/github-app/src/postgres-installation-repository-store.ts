import type { PgPoolLike } from "./postgres-store.js";

export interface InstallationRepositoryLink {
  installationId: number;
  repositoryId: number;
  repositoryFullName: string;
  updatedAt: string;
}

/** Durable registry populated only from Probot-verified installation webhooks. */
export class PostgresInstallationRepositoryStore {
  constructor(private readonly pool: PgPoolLike) {
    if (!pool || typeof pool.connect !== "function") {
      throw new TypeError("PostgreSQL pool is required");
    }
  }

  async activate(link: InstallationRepositoryLink): Promise<void> {
    validateLink(link);
    await this.query(
      `INSERT INTO uci_cd_installation_repositories
         (installation_id, repository_id, repository_full_name, active, updated_at)
       VALUES ($1, $2, $3, TRUE, $4)
       ON CONFLICT (installation_id, repository_id) DO UPDATE
       SET repository_full_name = EXCLUDED.repository_full_name,
           active = TRUE, updated_at = EXCLUDED.updated_at`,
      [link.installationId, link.repositoryId, link.repositoryFullName, link.updatedAt]
    );
  }

  async deactivate(installationId: number, repositoryIds?: readonly number[], updatedAt = new Date().toISOString()): Promise<void> {
    assertPositiveId(installationId, "installationId");
    if (!Number.isFinite(Date.parse(updatedAt))) throw new TypeError("updatedAt must be a valid timestamp");
    if (repositoryIds !== undefined &&
        (!Array.isArray(repositoryIds) || repositoryIds.length > 500 ||
         repositoryIds.some(id => !Number.isSafeInteger(id) || id <= 0))) {
      throw new TypeError("repositoryIds must contain at most 500 positive safe integers");
    }
    if (repositoryIds?.length === 0) return;
    const client = await this.pool.connect();
    try {
      // Deactivation and cancellation share one SQL statement/transaction.
      // Heartbeats require state='running', so a worker already executing a
      // removed repository loses its lease on the next heartbeat and must
      // terminate its sandbox. Unconsumed grants are revoked immediately.
      await client.query(
        `WITH deactivated AS (
           UPDATE uci_cd_installation_repositories
           SET active = FALSE, updated_at = $3
           WHERE installation_id = $1 AND active = TRUE
             AND ($2::bigint[] IS NULL OR repository_id = ANY($2::bigint[]))
           RETURNING lower(repository_full_name) AS repository
         ),
         cancelled AS (
           UPDATE uci_cd_jobs AS job
           SET state = 'cancelled',
               lease_owner = NULL,
               lease_expires_at = NULL,
               last_error_code = 'installation_repository_removed',
               updated_at = clock_timestamp()
           WHERE job.state IN ('queued', 'running')
             AND EXISTS (
               SELECT 1 FROM deactivated
               WHERE deactivated.repository = lower(job.repository)
             )
           RETURNING job.id
         ),
         cancellation_events AS (
           INSERT INTO uci_cd_check_run_outbox
             (job_id, event_type, payload, created_at, available_at)
           SELECT id, 'job_cancelled', '{}'::jsonb,
                  clock_timestamp(), clock_timestamp()
           FROM cancelled
           ON CONFLICT (job_id, event_type) DO NOTHING
           RETURNING job_id
         )
         UPDATE uci_cd_execution_grants AS execution_grant
         SET revoked_at = clock_timestamp()
         WHERE execution_grant.job_id IN (SELECT id FROM cancelled)
           AND execution_grant.revoked_at IS NULL
           AND execution_grant.consumed_at IS NULL`,
        [installationId, repositoryIds ?? null, updatedAt]
      );
    } finally {
      client.release();
    }
  }

  async isActive(link: {
    installationId: number;
    repositoryId: number;
    repositoryFullName: string;
  }): Promise<boolean> {
    if (!link || typeof link !== "object") throw new TypeError("installation repository link is required");
    assertPositiveId(link.installationId, "installationId");
    assertPositiveId(link.repositoryId, "repositoryId");
    if (typeof link.repositoryFullName !== "string" ||
        !isRepositoryFullName(link.repositoryFullName)) {
      throw new TypeError("repositoryFullName must use owner/repository format");
    }
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ authorized: boolean }>(
        `SELECT TRUE AS authorized
         FROM uci_cd_installation_repositories AS selected
         WHERE selected.installation_id = $1
           AND selected.repository_id = $2
           AND lower(selected.repository_full_name) = lower($3)
           AND selected.active = TRUE
           AND (SELECT COUNT(*)
                FROM uci_cd_installation_repositories AS active_link
                WHERE lower(active_link.repository_full_name) = lower($3)
                  AND active_link.active = TRUE) = 1
         LIMIT 1`,
        [link.installationId, link.repositoryId, link.repositoryFullName]
      );
      return result.rows.length === 1 && result.rows[0].authorized === true;
    } finally {
      client.release();
    }
  }

  async resolveInstallationId(repositoryFullName: string): Promise<number | undefined> {
    if (typeof repositoryFullName !== "string" ||
        !isRepositoryFullName(repositoryFullName)) {
      throw new TypeError("repositoryFullName must use owner/repository format");
    }
    const client = await this.pool.connect();
    try {
      const result = await client.query<{ installation_id: string | number }>(
        `SELECT installation_id
         FROM uci_cd_installation_repositories
         WHERE lower(repository_full_name) = lower($1) AND active = TRUE
         ORDER BY updated_at DESC
         LIMIT 2`,
        [repositoryFullName]
      );
      // Ambiguous or missing installation linkage fails closed.
      if (result.rows.length !== 1) return undefined;
      const id = Number(result.rows[0].installation_id);
      return Number.isSafeInteger(id) && id > 0 ? id : undefined;
    } finally {
      client.release();
    }
  }

  private async query(sql: string, values: readonly unknown[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query(sql, values);
    } finally {
      client.release();
    }
  }
}

function validateLink(link: InstallationRepositoryLink): void {
  if (!link || typeof link !== "object") throw new TypeError("installation repository link is required");
  assertPositiveId(link.installationId, "installationId");
  assertPositiveId(link.repositoryId, "repositoryId");
  if (typeof link.repositoryFullName !== "string" ||
      !isRepositoryFullName(link.repositoryFullName)) {
    throw new TypeError("repositoryFullName must use owner/repository format");
  }
  if (typeof link.updatedAt !== "string" || !Number.isFinite(Date.parse(link.updatedAt))) {
    throw new TypeError("updatedAt must be a valid timestamp");
  }
}

function assertPositiveId(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError(field + " must be a positive safe integer");
}

function isRepositoryFullName(value: string): boolean {
  if (typeof value !== "string" || value.length > 140) return false;
  const parts = value.split("/");
  if (parts.length !== 2) return false;
  const [owner, repository] = parts;
  return owner.length >= 1 && owner.length <= 39 &&
    /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) &&
    repository.length >= 1 && repository.length <= 100 &&
    repository !== "." && repository !== ".." &&
    /^[A-Za-z0-9_.-]+$/.test(repository);
}
