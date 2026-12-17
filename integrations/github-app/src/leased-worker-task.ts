import {
  runWorkerHeartbeatLoop,
  type WorkerHeartbeatRuntimeOptions,
  type WorkerHeartbeatLoopResult
} from "./worker-runtime.js";

export interface LeasedWorkerTaskOptions<T> {
  heartbeat: Omit<WorkerHeartbeatRuntimeOptions, "signal" | "onLeaseLost">;
  execute(signal: AbortSignal): Promise<T>;
  signal?: AbortSignal;
  /** Host hook for terminating the actual child process/container on lease loss. */
  terminate?: (reason: Extract<WorkerHeartbeatLoopResult, { status: "lease-lost" }>["reason"] | "cancelled") => void | Promise<void>;
  onLeaseLost?: (reason: Extract<WorkerHeartbeatLoopResult, { status: "lease-lost" }>["reason"]) => void;
}

export type LeasedWorkerTaskResult<T> =
  | { status: "completed"; value: T }
  | { status: "cancelled" }
  | { status: "lease-lost"; reason: Extract<WorkerHeartbeatLoopResult, { status: "lease-lost" }>["reason"] };

/**
 * Couples a cooperative task to its fenced heartbeat lifecycle.
 *
 * The task receives an AbortSignal. When the lease becomes stale, replayed,
 * mismatched or expires, the signal is aborted and the host termination hook
 * is awaited. A task that finishes first stops its heartbeat loop. The host
 * must implement terminate using its process/container supervisor; this
 * module never launches or supervises untrusted code itself.
 */
export async function runLeasedWorkerTask<T>(
  options: LeasedWorkerTaskOptions<T>
): Promise<LeasedWorkerTaskResult<T>> {
  if (!options || typeof options.execute !== "function") {
    throw new TypeError("leased task execute callback is required");
  }
  if (options.signal && typeof options.signal.aborted !== "boolean") {
    throw new TypeError("external AbortSignal is invalid");
  }
  if (options.terminate !== undefined && typeof options.terminate !== "function") {
    throw new TypeError("terminate must be a function");
  }

  const taskController = new AbortController();
  const heartbeatController = new AbortController();
  let leaseLossReason: Extract<WorkerHeartbeatLoopResult, { status: "lease-lost" }>["reason"] | undefined;
  let externalCancelled = false;

  const onExternalAbort = () => {
    externalCancelled = true;
    taskController.abort();
    heartbeatController.abort();
  };
  if (options.signal?.aborted) onExternalAbort();
  else options.signal?.addEventListener("abort", onExternalAbort, { once: true });

  // Shutdown can race with this microtask after the caller has dispatched a
  // job but before the executor starts. Never enter grant consumption or
  // untrusted execution once the task signal has already been aborted.
  type TaskOutcome =
    | { kind: "cancelled" }
    | { kind: "completed"; value: T }
    | { kind: "failed"; error: unknown };
  type FirstOutcome =
    | TaskOutcome
    | { kind: "heartbeat"; result: WorkerHeartbeatLoopResult }
    | { kind: "heartbeat-error"; error: unknown }
    | { kind: "external-abort" };

  const taskOutcome: Promise<TaskOutcome> = Promise.resolve().then(async (): Promise<TaskOutcome> => {
    if (taskController.signal.aborted) return { kind: "cancelled" };
    try {
      return { kind: "completed", value: await options.execute(taskController.signal) };
    } catch (error) {
      return { kind: "failed", error };
    }
  });

  const heartbeatPromise = runWorkerHeartbeatLoop({
    ...options.heartbeat,
    signal: heartbeatController.signal,
    onLeaseLost: reason => {
      leaseLossReason = reason;
      taskController.abort();
      options.onLeaseLost?.(reason);
    }
  });

  let resolveExternalAbort: (() => void) | undefined;
  const externalAbortPromise = options.signal
    ? new Promise<{ kind: "external-abort" }>(resolve => {
        resolveExternalAbort = () => resolve({ kind: "external-abort" });
        if (options.signal!.aborted) resolveExternalAbort();
        else options.signal!.addEventListener("abort", resolveExternalAbort, { once: true });
      })
    : new Promise<never>(() => undefined);

  try {
    const outcomes: Promise<FirstOutcome>[] = [
      taskOutcome,
      heartbeatPromise.then(
        result => ({ kind: "heartbeat", result }),
        error => ({ kind: "heartbeat-error", error })
      ),
      externalAbortPromise
    ];
    const first = await Promise.race(outcomes);

    // Lease loss is authoritative even if aborting the executor makes its
    // cancelled outcome win the Promise.race before the heartbeat result.
    if (leaseLossReason) {
      taskController.abort();
      await options.terminate?.(leaseLossReason);
      return { status: "lease-lost", reason: leaseLossReason };
    }

    if (first.kind === "external-abort" || first.kind === "cancelled") {
      taskController.abort();
      heartbeatController.abort();
      await options.terminate?.("cancelled");
      return { status: "cancelled" };
    }

    if (first.kind === "heartbeat") {
      if (first.result.status === "lease-lost") {
        taskController.abort();
        await options.terminate?.(first.result.reason);
        return first.result;
      }
      // Heartbeat can only stop normally when its signal is aborted.
      return { status: "cancelled" };
    }

    if (first.kind === "heartbeat-error") {
      // A failed heartbeat loop means lease ownership can no longer be proven.
      // Fence execution and finalization exactly as for an expired lease.
      taskController.abort();
      leaseLossReason = "lease-expired";
      try {
        options.onLeaseLost?.("lease-expired");
      } catch {
        // Observability cannot prevent fencing after heartbeat failure.
      }
      await options.terminate?.("lease-expired");
      return { status: "lease-lost", reason: "lease-expired" };
    }

    if (leaseLossReason) {
      taskController.abort();
      await options.terminate?.(leaseLossReason);
      return { status: "lease-lost", reason: leaseLossReason };
    }
    if (externalCancelled || options.signal?.aborted) {
      heartbeatController.abort();
      return { status: "cancelled" };
    }

    heartbeatController.abort();
    await heartbeatPromise;
    if (first.kind === "failed") throw first.error;
    return { status: "completed", value: first.value };
  } finally {
    options.signal?.removeEventListener("abort", onExternalAbort);
    if (resolveExternalAbort) options.signal?.removeEventListener("abort", resolveExternalAbort);
    heartbeatController.abort();
  }
}
