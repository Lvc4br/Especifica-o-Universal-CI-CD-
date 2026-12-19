import type { Probot } from "probot";
import type { OpenHostedPostgresRuntimeOptions } from "./hosted-postgres-runtime.js";
import { runHostedPostgresProcess } from "./hosted-postgres-process.js";
import type { RunHostedPostgresProcessOptions } from "./hosted-postgres-process.js";
import type { PostgresSandboxWorkerServiceOptions } from "./postgres-sandbox-worker-service.js";
import type { PostgresSandboxWorkerHostOptions, PostgresSandboxWorkerHostResult } from "./postgres-sandbox-worker-host.js";
import { runPostgresSandboxWorkerHost } from "./postgres-sandbox-worker-host.js";

export interface RunHostedPostgresSandboxWorkerHostOptions
  extends Omit<OpenHostedPostgresRuntimeOptions, "role"> {
  env: Readonly<Record<string, string | undefined>>;
  app: Pick<Probot, "auth">;
  worker: Omit<PostgresSandboxWorkerServiceOptions, "pool" | "signal">;
  outbox?: Pick<PostgresSandboxWorkerHostOptions["outbox"], "pollIntervalMs" | "onBatch" | "onError">;
  signal: AbortSignal;
  onReady?: RunHostedPostgresProcessOptions<PostgresSandboxWorkerHostResult>["onReady"];
}

/**
 * Hosted single-installation worker entry point. It verifies that the
 * injected worker identity, installation, API origin and HMAC secret match
 * the validated deployment environment before starting either loop.
 * The same bounded TLS pool is shared by worker and outbox and is closed
 * only after both loops have stopped.
 */
export async function runHostedPostgresSandboxWorkerHost(
  options: RunHostedPostgresSandboxWorkerHostOptions
): Promise<PostgresSandboxWorkerHostResult | undefined> {
  if (!options || !options.app || !options.worker || !options.signal) {
    throw new TypeError("hosted worker options, Probot app and shutdown signal are required");
  }
  const { app, worker, outbox, onReady, signal, env, Pool, poolOptions } = options;
  return runHostedPostgresProcess<PostgresSandboxWorkerHostResult>({
    role: "worker",
    env,
    Pool,
    ...(poolOptions ? { poolOptions } : {}),
    signal,
    ...(onReady ? { onReady } : {}),
    run: async runtime => {
      const config = runtime.config;
      if (!config.installationId || !config.workerId || !config.apiBaseUrl) {
        throw new Error("validated worker configuration is incomplete");
      }
      if (worker.workerId !== config.workerId ||
          worker.workerSecret !== env.UCI_WORKER_HMAC_SECRET ||
          worker.apiBaseUrl !== config.apiBaseUrl ||
          worker.dispatch.installationId !== config.installationId) {
        throw new Error("injected worker identity, installation, API origin or HMAC secret does not match hosted configuration");
      }
      return runPostgresSandboxWorkerHost({
        pool: runtime.pool,
        signal,
        worker,
        outbox: {
          app,
          installationId: config.installationId,
          ...(outbox?.pollIntervalMs === undefined ? {} : { pollIntervalMs: outbox.pollIntervalMs }),
          ...(outbox?.onBatch ? { onBatch: outbox.onBatch } : {}),
          ...(outbox?.onError ? { onError: outbox.onError } : {})
        }
      });
    }
  });
}
