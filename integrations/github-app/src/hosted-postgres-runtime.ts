import {
  validateHostedProcessConfig,
  type HostedProcessConfig,
  type HostedProcessRole
} from "./hosted-config.js";
import {
  createHostedPostgresPool,
  type HostedPostgresPool,
  type HostedPostgresPoolOptions,
  type PostgresPoolDriver
} from "./hosted-postgres-pool.js";
import { loadPostgresMigrations } from "./postgres-migration-loader.js";
import { verifyPostgresMigrationState } from "./postgres-migration-readiness.js";
import type { PostgresMigration } from "./postgres-store.js";

export interface OpenHostedPostgresRuntimeOptions {
  role: HostedProcessRole;
  env: Readonly<Record<string, string | undefined>>;
  Pool: PostgresPoolDriver;
  poolOptions?: HostedPostgresPoolOptions;
  migrationsDirectory?: string;
}

export interface HostedPostgresRuntime {
  config: HostedProcessConfig;
  pool: HostedPostgresPool;
  migrations: PostgresMigration[];
  migrationState: { appliedVersion: number; migrationCount: number };
  close(): Promise<void>;
}

/**
 * Open a role-scoped PostgreSQL runtime after validating host config,
 * establishing a bounded TLS pool, checking connectivity and verifying the
 * exact release migration ledger. This never applies migrations or starts
 * application loops. The caller owns process supervision and must close it.
 */
export async function openHostedPostgresRuntime(
  options: OpenHostedPostgresRuntimeOptions
): Promise<HostedPostgresRuntime> {
  if (!options || !options.env || !options.Pool) {
    throw new TypeError("Hosted PostgreSQL runtime options are required");
  }
  const config = validateHostedProcessConfig(options.role, options.env);
  const pool = createHostedPostgresPool(config.databaseUrl, options.Pool, options.poolOptions);
  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await pool.end();
  };

  try {
    await pool.query("SELECT 1");
    const migrations = await loadPostgresMigrations(options.migrationsDirectory);
    const migrationState = await verifyPostgresMigrationState(pool, migrations);
    return { config, pool, migrations, migrationState, close };
  } catch (error) {
    try { await close(); } catch { /* preserve startup failure */ }
    throw error;
  }
}
