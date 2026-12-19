import type { PgPoolLike } from "./postgres-store.js";

export interface HostedPostgresPoolOptions {
  maxConnections?: number;
  connectionTimeoutMs?: number;
  idleTimeoutMs?: number;
  statementTimeoutMs?: number;
  queryTimeoutMs?: number;
  lockTimeoutMs?: number;
}
export interface HostedPostgresPoolConfig {
  connectionString: string; max: number; connectionTimeoutMillis: number;
  idleTimeoutMillis: number; statement_timeout: number; query_timeout: number;
  lock_timeout: number; keepAlive: true; keepAliveInitialDelayMillis: number;
  ssl: { rejectUnauthorized: true };
}
export interface HostedPostgresPool extends PgPoolLike {
  query<Row = Record<string, unknown>>(text: string, values?: readonly unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>;
  end(): Promise<void>;
}
export interface PostgresPoolDriver { new (config: HostedPostgresPoolConfig): HostedPostgresPool; }
const DEFAULTS = { maxConnections: 10, connectionTimeoutMs: 5000, idleTimeoutMs: 30000, statementTimeoutMs: 15000, queryTimeoutMs: 20000, lockTimeoutMs: 5000 };

function boundedInteger(value: number | undefined, fallback: number, minimum: number, maximum: number, name: string): number {
  const selected = value ?? fallback;
  if (!Number.isSafeInteger(selected) || selected < minimum || selected > maximum) {
    throw new TypeError(name + " must be an integer between " + minimum + " and " + maximum);
  }
  return selected;
}

/** Build a bounded node-postgres-compatible pool with mandatory TLS verification. */
export function createHostedPostgresPool(databaseUrl: string, Pool: PostgresPoolDriver, options: HostedPostgresPoolOptions = {}): HostedPostgresPool {
  if (typeof Pool !== "function") throw new TypeError("A PostgreSQL Pool driver constructor is required");
  let url: URL;
  try { url = new URL(databaseUrl); } catch { throw new TypeError("A valid PostgreSQL database URL is required"); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.pathname || url.pathname === "/") {
    throw new TypeError("A PostgreSQL database URL is required");
  }
  const sslModes = url.searchParams.getAll("sslmode");
  if (sslModes.length !== 1 || !["verify-ca", "verify-full"].includes(sslModes[0] ?? "")) {
    throw new TypeError("PostgreSQL TLS must use sslmode=verify-ca or sslmode=verify-full");
  }
  // Remove sslmode so connection-string parsing cannot override the explicit TLS object.
  url.searchParams.delete("sslmode");
  const config: HostedPostgresPoolConfig = {
    connectionString: url.toString(),
    max: boundedInteger(options.maxConnections, DEFAULTS.maxConnections, 1, 50, "maxConnections"),
    connectionTimeoutMillis: boundedInteger(options.connectionTimeoutMs, DEFAULTS.connectionTimeoutMs, 250, 60000, "connectionTimeoutMs"),
    idleTimeoutMillis: boundedInteger(options.idleTimeoutMs, DEFAULTS.idleTimeoutMs, 1000, 300000, "idleTimeoutMs"),
    statement_timeout: boundedInteger(options.statementTimeoutMs, DEFAULTS.statementTimeoutMs, 1000, 120000, "statementTimeoutMs"),
    query_timeout: boundedInteger(options.queryTimeoutMs, DEFAULTS.queryTimeoutMs, 1000, 120000, "queryTimeoutMs"),
    lock_timeout: boundedInteger(options.lockTimeoutMs, DEFAULTS.lockTimeoutMs, 250, 60000, "lockTimeoutMs"),
    keepAlive: true,
    keepAliveInitialDelayMillis: 10000,
    ssl: { rejectUnauthorized: true }
  };
  return new Pool(config);
}
