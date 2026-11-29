import type { Probot } from "probot";
import {
  PostgresOrchestrationStore,
  type PgPoolLike
} from "./postgres-store.js";
import { createGitHubAppIngestionPlugin } from "./event-ingestion.js";

const REQUIRED_CONSTRAINTS = [
  "uci_cd_deliveries_pkey",
  "uci_cd_jobs_pkey",
  "uci_cd_jobs_pr_head_unique",
  "uci_cd_jobs_installation_id_positive",
  "uci_cd_jobs_repository_id_positive"
] as const;

const REQUIRED_COLUMNS = [
  "uci_cd_deliveries.delivery_id",
  "uci_cd_deliveries.received_at",
  "uci_cd_deliveries.payload_digest",
  "uci_cd_jobs.id",
  "uci_cd_jobs.repository",
  "uci_cd_jobs.pull_request_number",
  "uci_cd_jobs.head_sha",
  "uci_cd_jobs.state",
  "uci_cd_jobs.created_at",
  "uci_cd_jobs.updated_at",
  "uci_cd_jobs.installation_id",
  "uci_cd_jobs.repository_id"
] as const;

export interface GitHubAppRuntimeDependencies {
  app: Probot;
  pool: PgPoolLike;
  now?: () => string;
}
export interface GitHubAppRuntime {
  store: PostgresOrchestrationStore;
}

/** Fail closed when migrations 001 or 003 are absent; never runs DDL at startup. */
export async function assertGitHubAppSchema(pool: PgPoolLike): Promise<void> {
  const client = await pool.connect();
  try {
    const result = await client.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name IN ('uci_cd_deliveries', 'uci_cd_jobs')`
    );
    const found = new Set(result.rows.map(row => row.table_name + "." + row.column_name));
    const missing = REQUIRED_COLUMNS.filter(column => !found.has(column));
    if (missing.length > 0) {
      throw new Error(
        "GitHub App database schema is incomplete. Apply migrations 001 and 003; missing: " +
        missing.join(", ")
      );
    }
    const constraints = await client.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE conrelid IN ('uci_cd_deliveries'::regclass, 'uci_cd_jobs'::regclass)`
    );
    const foundConstraints = new Set(constraints.rows.map(row => row.conname));
    const missingConstraints = REQUIRED_CONSTRAINTS.filter(name => !foundConstraints.has(name));
    if (missingConstraints.length > 0) {
      throw new Error(
        "GitHub App database constraints are incomplete. Reapply migrations 001 and 003; missing: " +
        missingConstraints.join(", ")
      );
    }
  } finally {
    client.release();
  }
}

/**
 * Explicitly registers metadata-only PR ingestion on a host-configured Probot
 * instance. The default plugin entry point is intentionally not modified.
 */
export async function registerGitHubAppRuntime(
  dependencies: GitHubAppRuntimeDependencies
): Promise<GitHubAppRuntime> {
  await assertGitHubAppSchema(dependencies.pool);
  const store = new PostgresOrchestrationStore(dependencies.pool);
  createGitHubAppIngestionPlugin({
    store,
    ...(dependencies.now ? { now: dependencies.now } : {})
  })(dependencies.app);
  return { store };
}
