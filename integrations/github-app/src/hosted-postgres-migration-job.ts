import {
  validateHostedProcessConfig
} from "./hosted-config.js";
import {
  createHostedPostgresPool,
  type HostedPostgresPoolOptions,
  type PostgresPoolDriver
} from "./hosted-postgres-pool.js";
import { loadPostgresMigrations } from "./postgres-migration-loader.js";
import {
  applyPostgresMigrations,
  type PostgresMigrationResult
} from "./postgres-store.js";

export interface RunHostedPostgresMigrationJobOptions {
  env: Readonly<Record<string, string | undefined>>;
  Pool: PostgresPoolDriver;
  poolOptions?: HostedPostgresPoolOptions;
  migrationsDirectory?: string;
}

/**
 * Run the reviewed PostgreSQL migration set as a one-shot release job.
 * Configuration, connection and migration loading are validated before any
 * schema change; applyPostgresMigrations serializes concurrent jobs and
 * verifies the immutable checksum history. This helper owns and always closes
 * its pool, but deliberately does not start or supervise application roles.
 */
export async function runHostedPostgresMigrationJob(
  options: RunHostedPostgresMigrationJobOptions
): Promise<PostgresMigrationResult> {
  if (!options || !options.env || !options.Pool) {
    throw new TypeError("Hosted PostgreSQL migration job options are required");
  }

  const config = validateHostedProcessConfig("migration", options.env);
  const pool = createHostedPostgresPool(config.databaseUrl, options.Pool, options.poolOptions);
  try {
    await pool.query("SELECT 1");
    const migrations = await loadPostgresMigrations(options.migrationsDirectory);
    return await applyPostgresMigrations(pool, migrations);
  } finally {
    await pool.end();
  }
}
