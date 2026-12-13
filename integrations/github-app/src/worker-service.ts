import type { DispatchedWorkerJob } from "./worker-dispatcher.js";
import {
  runLeasedWorkerTask,
  type LeasedWorkerTaskResult
} from "./leased-worker-task.js";
import type { WorkerHeartbeatTransport } from "./worker-runtime.js";

export type WorkerJobOutcome<T> =
  | { status: "success"; result: T }
  | { status: "failure"; error: { name: string; message: string } };

export interface WorkerServiceDispatcher {
  dispatchNext(): Promise<DispatchedWorkerJob | undefined>;
}

export interface WorkerServiceOptions<T> {
  workerId: string;
  workerSecret: string;
  dispatcher: WorkerServiceDispatcher;
  heartbeatTransport: WorkerHeartbeatTransport;
  /** Atomically consumes the durable one-time grant; execution is forbidden unless true. */
  consumeGrant(job: DispatchedWorkerJob): Promise<boolean>;
  /** Runs only after consumeGrant has succeeded. */
  execute(job: DispatchedWorkerJob, signal: AbortSignal): Promise<T>;
  /** Must persist a fenced terminal transition; never trust a stale lease. */
  finalize(job: DispatchedWorkerJob, outcome: WorkerJobOutcome<T>): Promise<void>;
  /** Must terminate the actual VM/process when a lease is lost. */
  terminate?: (reason: "stale" | "replay" | "lease-expired" | "generation-mismatch" | "cancelled") => void | Promise<void>;
  signal: AbortSignal;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  retryIntervalMs?: number;
  safetyMarginMs?: number;
  sleep?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  onError?: (error: unknown, phase: "poll" | "execute" | "terminate" | "finalize") => void;
  onLeaseLost?: (job: DispatchedWorkerJob, reason: "stale" | "replay" | "lease-expired" | "generation-mismatch") => void;
}

class WorkerShutdownBeforeExecutionError extends Error {
  constructor() {
    super("Worker shutdown was requested before execution started");
    this.name = "WorkerShutdownBeforeExecutionError";
  }
}

export interface WorkerServiceResult {
  status: "stopped";
  jobsCompleted: number;
  jobsFailed: number;
  leasesLost: number;
}

/**
 * Sequential worker host loop. It connects durable dispatch, lease heartbeat,
 * host-provided grant consumption/execution, and fenced terminal persistence.
 *
 * The host remains responsible for credentials, sandbox construction,
 * artifact upload, Check Run publication and database-backed finalization.
 * A job is never finalized after lease loss or external cancellation.
 */
export async function runWorkerService<T>(
  options: WorkerServiceOptions<T>
): Promise<WorkerServiceResult> {
  validateOptions(options);
  const sleep = options.sleep ?? abortableSleep;
  let jobsCompleted = 0;
  let jobsFailed = 0;
  let leasesLost = 0;

  while (!options.signal.aborted) {
    let dispatched: DispatchedWorkerJob | undefined;
    try {
      dispatched = await options.dispatcher.dispatchNext();
    } catch (error) {
      reportError(options, error, "poll");
      await sleep(options.pollIntervalMs ?? 5_000, options.signal);
      continue;
    }

    if (options.signal.aborted) break;
    if (!dispatched) {
      await sleep(options.pollIntervalMs ?? 5_000, options.signal);
      continue;
    }

    if (dispatched.job.leaseOwner !== options.workerId) {
      const error = new Error("Dispatched job lease owner does not match this worker");
      reportError(options, error, "poll");
      await sleep(options.pollIntervalMs ?? 5_000, options.signal);
      continue;
    }

    let taskResult: LeasedWorkerTaskResult<T> | undefined;
    let executionError: unknown;
    let leaseLossReason: "stale" | "replay" | "lease-expired" | "generation-mismatch" | undefined;
    try {
      taskResult = await runLeasedWorkerTask<T>({
        heartbeat: {
          workerId: options.workerId,
          secret: options.workerSecret,
          jobId: dispatched.job.id,
          leaseGeneration: dispatched.job.leaseGeneration,
          initialLeaseExpiresAt: dispatched.job.leaseExpiresAt,\n          serverTimeAnchor: dispatched.serverTimeAnchor,
          transport: options.heartbeatTransport,
          ...(options.heartbeatIntervalMs === undefined ? {} : { heartbeatIntervalMs: options.heartbeatIntervalMs }),
          ...(options.retryIntervalMs === undefined ? {} : { retryIntervalMs: options.retryIntervalMs }),
          ...(options.safetyMarginMs === undefined ? {} : { safetyMarginMs: options.safetyMarginMs })
        },
        signal: options.signal,
        execute: async signal => {
          const consumed = await options.consumeGrant(dispatched!);
          if (consumed !== true) throw new Error("Execution grant was rejected or already consumed");
          // Grant consumption can await PostgreSQL while shutdown is requested.
          // Do not enter untrusted execution after that asynchronous boundary.
          if (signal.aborted || options.signal.aborted) {
            throw new WorkerShutdownBeforeExecutionError();
          }
          return options.execute(dispatched!, signal);
        },
        terminate: options.terminate,
        onLeaseLost: reason => {
          leaseLossReason = reason;
          options.onLeaseLost?.(dispatched!, reason);
        }
      });
    } catch (error) {
      if (leaseLossReason) {
        // Even a failed VM termination must never turn a stale lease into a
        // terminal job write. Keep the lease fenced and surface the error.
        taskResult = { status: "lease-lost", reason: leaseLossReason };
      } else {
        executionError = error;
      }
      reportError(options, error, leaseLossReason ? "terminate" : "execute");
    }

    if (options.signal.aborted || taskResult?.status === "cancelled" ||
        taskResult?.status === "lease-lost") {
      if (taskResult?.status === "lease-lost") leasesLost += 1;
      if (options.signal.aborted) break;
      continue;
    }

    const outcome: WorkerJobOutcome<T> = executionError !== undefined
      ? { status: "failure", error: safeError(executionError) }
      : taskResult?.status === "completed"
        ? { status: "success", result: taskResult.value }
        : { status: "failure", error: { name: "WorkerExecutionError", message: "Worker execution ended without a result" } };

    try {
      await options.finalize(dispatched, outcome);
      if (outcome.status === "success") jobsCompleted += 1;
      else jobsFailed += 1;
    } catch (error) {
      reportError(options, error, "finalize");
      // Do not attempt a second terminal write here. The durable lease expiry
      // and dispatcher retry policy own recovery from a failed finalization.
    }
  }

  return { status: "stopped", jobsCompleted, jobsFailed, leasesLost };
}

function validateOptions<T>(options: WorkerServiceOptions<T>): void {
  if (!options || typeof options !== "object") throw new TypeError("worker service options are required");
  if (typeof options.workerId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(options.workerId)) {
    throw new TypeError("workerId is invalid");
  }
  if (typeof options.workerSecret !== "string" || options.workerSecret.length < 32) {
    throw new TypeError("workerSecret must contain at least 32 characters");
  }
  if (!options.dispatcher || typeof options.dispatcher.dispatchNext !== "function") {
    throw new TypeError("worker dispatcher is required");
  }
  if (!options.heartbeatTransport || typeof options.heartbeatTransport.post !== "function") {
    throw new TypeError("heartbeat transport is required");
  }
  if (typeof options.consumeGrant !== "function" || typeof options.execute !== "function" || typeof options.finalize !== "function") {
    throw new TypeError("worker execute and finalize callbacks are required");
  }
  if (!options.signal || typeof options.signal.aborted !== "boolean") {
    throw new TypeError("worker AbortSignal is required");
  }
  for (const [name, value, fallback, min, max] of [
    ["pollIntervalMs", options.pollIntervalMs, 5_000, 100, 300_000],
    ["heartbeatIntervalMs", options.heartbeatIntervalMs, 30_000, 100, 300_000],
    ["retryIntervalMs", options.retryIntervalMs, 5_000, 50, 60_000],
    ["safetyMarginMs", options.safetyMarginMs, 15_000, 1_000, 120_000]
  ] as const) {
    const resolved = value ?? fallback;
    if (!Number.isSafeInteger(resolved) || resolved < min || resolved > max) {
      throw new TypeError(name + " is outside its allowed bounds");
    }
  }
  if (options.sleep !== undefined && typeof options.sleep !== "function") {
    throw new TypeError("sleep must be a function");
  }
}

function reportError<T>(options: WorkerServiceOptions<T>, error: unknown, phase: "poll" | "execute" | "terminate" | "finalize"): void {
  // Observability must not stop polling or alter lease/finalization decisions.
  try {
    options.onError?.(error, phase);
  } catch {
    // The host's reporting callback is best-effort and cannot own worker control flow.
  }
}

function safeError(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return {
      name: error.name.slice(0, 128) || "Error",
      message: error.message.slice(0, 2_000) || "Worker execution failed"
    };
  }
  return { name: "WorkerExecutionError", message: "Worker execution failed with a non-Error value" };
}

function abortableSleep(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(done, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      done();
    };
    function done(): void {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
