import type { PgPoolLike } from "./postgres-store.js";
import type { PostgresSandboxWorkerServiceOptions } from "./postgres-sandbox-worker-service.js";
import { runPostgresSandboxWorkerService } from "./postgres-sandbox-worker-service.js";
import type { RunProbotPostgresCheckRunOutboxOptions } from "./probot-installation-auth.js";
import { runProbotPostgresInstallationCheckRunOutbox } from "./probot-installation-auth.js";
import type { WorkerServiceResult } from "./worker-service.js";
import type { CheckRunOutboxRuntimeResult } from "./check-run-outbox-runtime.js";

export interface PostgresSandboxWorkerHostOptions {
  /** One pool is shared by the dispatcher, artifact finalizer and Check Run outbox. */
  pool: PgPoolLike;
  worker: Omit<PostgresSandboxWorkerServiceOptions, "pool" | "signal">;
  outbox: Omit<RunProbotPostgresCheckRunOutboxOptions, "pool" | "signal">;
  /** Required host-owned shutdown signal. This helper never installs process signal handlers. */
  signal: AbortSignal;
}

export interface PostgresSandboxWorkerHostResult {
  worker: WorkerServiceResult;
  outbox: CheckRunOutboxRuntimeResult;
}

/**
 * Supervises the single-installation PostgreSQL sandbox worker and its
 * Probot-authenticated Check Run outbox as one process unit.
 *
 * Both loops share one pool, installation identity and AbortSignal. If either
 * loop fails or stops unexpectedly, the other is aborted and awaited before
 * the failure is surfaced. The caller still owns Probot listener startup,
 * migrations, readiness/health endpoints, secrets and pool shutdown.
 */
export async function runPostgresSandboxWorkerHost(
  options: PostgresSandboxWorkerHostOptions
): Promise<PostgresSandboxWorkerHostResult> {
  if (!options || !options.pool || typeof options.pool.connect !== "function") {
    throw new TypeError("a shared PostgreSQL pool is required");
  }
  if (!options.signal || typeof options.signal.aborted !== "boolean" ||
      typeof options.signal.addEventListener !== "function") {
    throw new TypeError("a host-owned AbortSignal is required");
  }
  if (!options.worker || !options.outbox ||
      options.worker.dispatch.installationId !== options.outbox.installationId) {
    throw new TypeError("worker and Check Run outbox must use the same GitHub App installation");
  }

  const controller = new AbortController();
  const abortFromHost = (): void => controller.abort(options.signal.reason);
  if (options.signal.aborted) abortFromHost();
  else options.signal.addEventListener("abort", abortFromHost, { once: true });

  const workerPromise = runPostgresSandboxWorkerService({
    ...options.worker,
    pool: options.pool,
    signal: controller.signal
  });
  const outboxPromise = runProbotPostgresInstallationCheckRunOutbox({
    ...options.outbox,
    pool: options.pool,
    signal: controller.signal
  });

  try {
    const first = await Promise.race([
      workerPromise.then(value => ({ component: "worker" as const, value }), error => ({
        component: "worker" as const, error
      })),
      outboxPromise.then(value => ({ component: "outbox" as const, value }), error => ({
        component: "outbox" as const, error
      }))
    ]);

    const firstError = "error" in first ? first.error : undefined;
    if (!controller.signal.aborted) {
      controller.abort(firstError ?? new Error(first.component + " loop stopped unexpectedly"));
    }
    const [worker, outbox] = await Promise.allSettled([workerPromise, outboxPromise]);
    const failures = [worker, outbox]
      .filter((result): result is PromiseRejectedResult => result.status === "rejected")
      .map(result => result.reason);
    if (failures.length > 0) {
      throw new AggregateError(failures, "PostgreSQL sandbox worker host failed");
    }
    if (!options.signal.aborted) {
      throw new Error(first.component + " loop stopped before host shutdown was requested");
    }
    return {
      worker: (worker as PromiseFulfilledResult<WorkerServiceResult>).value,
      outbox: (outbox as PromiseFulfilledResult<CheckRunOutboxRuntimeResult>).value
    };
  } finally {
    options.signal.removeEventListener("abort", abortFromHost);
    if (!controller.signal.aborted) controller.abort();
  }
}
