import type { KeyObject } from "node:crypto";
import type { PgPoolLike } from "./postgres-store.js";
import { PostgresExecutionGrantStore } from "./execution-grant-service.js";
import type { ExecutionCapability } from "./execution-grant.js";
import { PostgresWorkerDispatcher } from "./worker-dispatcher.js";
import type { WorkerDispatchOptions } from "./worker-dispatcher.js";
import { createDurableWorkerGrantConsumer } from "./worker-grant-consumer.js";
import { createFetchWorkerHeartbeatTransport } from "./worker-http-client.js";
import type { WorkerHttpClientOptions } from "./worker-http-client.js";
import { runWorkerService } from "./worker-service.js";
import type { WorkerServiceOptions, WorkerServiceResult } from "./worker-service.js";

export interface PostgresWorkerServiceOptions<T>
  extends Omit<WorkerServiceOptions<T>, "dispatcher" | "heartbeatTransport" | "consumeGrant"> {
  pool: PgPoolLike;
  /** Signing policy/key configuration; workerId is always taken from the host identity. */
  dispatch: Omit<WorkerDispatchOptions, "workerId">;
  /** HTTPS origin of the trusted worker API. */
  apiBaseUrl: string;
  resolvePublicKey(keyId: string): Promise<KeyObject | undefined>;
  fetch?: WorkerHttpClientOptions["fetch"];
  maxResponseBytes?: number;
}

/**
 * Composition root for a single PostgreSQL-backed worker process.
 *
 * Wires the transactional dispatcher, durable one-use grant consumer and
 * abortable HTTPS heartbeat transport into the sequential worker loop.
 * Database pools, signing/private keys, HMAC secrets, public-key resolution,
 * execution, artifact finalization and VM termination remain host-injected.
 * This function does not run migrations, load secrets, deploy routes or
 * publish Check Runs.
 */
export async function runPostgresWorkerService<T>(
  options: PostgresWorkerServiceOptions<T>
): Promise<WorkerServiceResult> {
  if (!options || !options.pool || typeof options.pool.connect !== "function") {
    throw new TypeError("PostgreSQL pool is required");
  }
  if (!options.dispatch || typeof options.dispatch !== "object") {
    throw new TypeError("worker dispatch configuration is required");
  }
  if (typeof options.resolvePublicKey !== "function") {
    throw new TypeError("grant public-key resolver is required");
  }

  const {
    pool,
    dispatch,
    apiBaseUrl,
    resolvePublicKey,
    fetch: fetchImpl,
    maxResponseBytes,
    ...workerOptions
  } = options;

  const dispatcher = new PostgresWorkerDispatcher(pool, {
    ...dispatch,
    workerId: workerOptions.workerId
  });
  const consumeGrant = createDurableWorkerGrantConsumer({
    persistence: new PostgresExecutionGrantStore(pool),
    resolvePublicKey
  });
  const heartbeatTransport = createFetchWorkerHeartbeatTransport({
    baseUrl: apiBaseUrl,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
    ...(maxResponseBytes === undefined ? {} : { maxResponseBytes })
  });

  return runWorkerService({
    ...workerOptions,
    dispatcher,
    consumeGrant,
    heartbeatTransport
  });
}
