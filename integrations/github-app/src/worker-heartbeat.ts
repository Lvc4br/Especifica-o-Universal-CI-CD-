import { TextDecoder } from "node:util";
import type { PgPoolLike } from "./postgres-store.js";
import {
  verifyWorkerRequest,
  type WorkerAuthenticationInput,
  type WorkerCredentialProvider
} from "./worker-authentication.js";

export const WORKER_HEARTBEAT_PATH = "/api/uci/workers/heartbeat";
const MAX_HEARTBEAT_BODY_BYTES = 16 * 1024;

export interface WorkerHeartbeatOptions {
  pool: PgPoolLike;
  credentials: WorkerCredentialProvider;
  now?: () => number;
  maxClockSkewSeconds?: number;
  /** Server-controlled lease extension; never accepted from worker payload. */
  leaseDurationSeconds?: number;
}

export interface WorkerHeartbeatInput extends WorkerAuthenticationInput {}

export type WorkerHeartbeatResult =
  | { status: "renewed"; leaseExpiresAt: string; serverNow: string; leaseGeneration: number }
  | { status: "stale" }
  | { status: "replay" };

/**
 * Authenticated heartbeat with replay protection and lease renewal in one
 * transaction. A stale lease rolls back nonce consumption; a replay cannot
 * extend the lease. PostgreSQL's clock is authoritative for expiry.
 */
export async function renewWorkerHeartbeat(
  input: WorkerHeartbeatInput,
  options: WorkerHeartbeatOptions
): Promise<WorkerHeartbeatResult> {
  if (!options || !options.pool || !options.credentials) {
    throw new TypeError("heartbeat dependencies are required");
  }
  if (input.method !== "POST" || input.path !== WORKER_HEARTBEAT_PATH) {
    throw new TypeError("heartbeat must use the canonical POST route");
  }
  const leaseDurationSeconds = options.leaseDurationSeconds ?? 120;
  if (!Number.isSafeInteger(leaseDurationSeconds) || leaseDurationSeconds < 15 || leaseDurationSeconds > 3600) {
    throw new TypeError("server leaseDurationSeconds must be between 15 and 3600");
  }

  // PostgreSQL is the lease authority, so it must also be the default
  // authentication clock. This avoids rejecting valid workers when the API
  // host clock drifts from the database clock. The injectable clock remains
  // available for deterministic tests and explicitly controlled deployments.
  let authenticationNow = options.now;
  if (!authenticationNow) {
    const clockClient = await options.pool.connect();
    try {
      const clock = await clockClient.query<{ server_now: string }>(
        "SELECT clock_timestamp()::text AS server_now"
      );
      const serverNow = clock.rows[0]?.server_now;
      const serverNowMs = typeof serverNow === "string" ? Date.parse(serverNow) : NaN;
      if (!Number.isSafeInteger(serverNowMs) || serverNowMs < 0) {
        throw new TypeError("PostgreSQL returned an invalid authentication clock");
      }
      authenticationNow = () => serverNowMs;
    } finally {
      clockClient.release();
    }
  }

  const verified = await verifyWorkerRequest(input, {
    credentials: options.credentials,
    now: authenticationNow,
    maxClockSkewSeconds: options.maxClockSkewSeconds,
    maxBodyBytes: MAX_HEARTBEAT_BODY_BYTES
  });
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(input.rawBody));
  } catch {
    throw new TypeError("heartbeat body must be valid UTF-8 JSON");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("heartbeat body must be an object");
  }
  const body = payload as Record<string, unknown>;
  if (Object.keys(body).sort().join(",") !== "jobId,leaseGeneration" ||
      typeof body.jobId !== "string" || body.jobId.length < 1 || body.jobId.length > 256 ||
      !Number.isSafeInteger(body.leaseGeneration) || (body.leaseGeneration as number) < 1) {
    throw new TypeError("heartbeat body must contain only jobId and leaseGeneration");
  }

  const client = await options.pool.connect();
  let transactionOpen = false;
  try {
    await client.query("BEGIN");
    transactionOpen = true;

    const nonce = await client.query<{ worker_id: string }>(
      `INSERT INTO uci_cd_worker_nonces (worker_id, nonce, expires_at)
       SELECT $1, $2, $3
       WHERE $3::timestamptz > clock_timestamp()
       ON CONFLICT (worker_id, nonce) DO NOTHING
       RETURNING worker_id`,
      [verified.workerId, verified.nonce, verified.nonceExpiresAt]
    );
    if (nonce.rows.length !== 1) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return { status: "replay" };
    }

    const renewed = await client.query<{ lease_expires_at: string; server_now: string; lease_generation: number }>(
      `UPDATE uci_cd_jobs
       SET lease_expires_at = clock_timestamp() + ($1 * INTERVAL '1 second'),
           updated_at = clock_timestamp()
       WHERE id = $2
         AND state = 'running'
         AND lease_owner = $3
         AND lease_generation = $4
         AND lease_expires_at > clock_timestamp()
       RETURNING lease_expires_at, clock_timestamp() AS server_now, lease_generation`,
      [leaseDurationSeconds, body.jobId, verified.workerId, body.leaseGeneration]
    );
    if (renewed.rows.length !== 1) {
      await client.query("ROLLBACK");
      transactionOpen = false;
      return { status: "stale" };
    }

    await client.query("COMMIT");
    transactionOpen = false;
    return {
      status: "renewed",
      leaseExpiresAt: new Date(renewed.rows[0].lease_expires_at).toISOString(),
      serverNow: new Date(renewed.rows[0].server_now).toISOString(),
      leaseGeneration: Number(renewed.rows[0].lease_generation)
    };
  } catch (error) {
    if (transactionOpen) {
      try { await client.query("ROLLBACK"); } catch { /* preserve original error */ }
    }
    throw error;
  } finally {
    client.release();
  }
}
