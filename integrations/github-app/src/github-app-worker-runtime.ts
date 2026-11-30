import type { WorkerProcessResult } from "./github-app-job-worker.js";

export interface WorkerProcessNext {
  processNext(): Promise<WorkerProcessResult>;
}

export type GitHubAppWorkerRuntimeState = "stopped" | "running" | "stopping" | "failed";

export interface GitHubAppWorkerRuntimeOptions {
  worker: WorkerProcessNext;
  /** Delay between normal completed cycles. Defaults to 250 ms. */
  pollIntervalMs?: number;
  /** Delay when no queued job is available. Defaults to 2 seconds. */
  idlePollIntervalMs?: number;
  /** Delay after retryable failures or unexpected worker errors. Defaults to 5 seconds. */
  failureBackoffMs?: number;
  /** Called with a safe code only; never receives raw exceptions or secrets. */
  onCycleError?: (code: "worker_cycle_error") => void;
}

export interface GitHubAppWorkerRuntimeHealth {
  state: GitHubAppWorkerRuntimeState;
  activeCycle: boolean;
  cyclesCompleted: number;
  consecutiveErrors: number;
  lastCycleAt?: string;
  lastResult?: WorkerProcessResult;
}

/**
 * Host-controlled polling lifecycle for the one-iteration job worker.
 *
 * start() is explicit and never called by module import or webhook startup.
 * stop() prevents another cycle and waits for the active cycle to finish;
 * it does not kill an executor mid-job. The isolated provider remains
 * responsible for hard execution timeouts and lease-aware cancellation.
 */
export class GitHubAppWorkerRuntime {
  private state: GitHubAppWorkerRuntimeState = "stopped";
  private activeCycle = false;
  private cyclesCompleted = 0;
  private consecutiveErrors = 0;
  private lastCycleAt: string | undefined;
  private lastResult: WorkerProcessResult | undefined;
  private controller: AbortController | undefined;
  private loopPromise: Promise<void> | undefined;
  private readonly pollIntervalMs: number;
  private readonly idlePollIntervalMs: number;
  private readonly failureBackoffMs: number;

  constructor(private readonly options: GitHubAppWorkerRuntimeOptions) {
    if (!options || !options.worker || typeof options.worker.processNext !== "function") {
      throw new TypeError("worker.processNext is required");
    }
    this.pollIntervalMs = options.pollIntervalMs ?? 250;
    this.idlePollIntervalMs = options.idlePollIntervalMs ?? 2_000;
    this.failureBackoffMs = options.failureBackoffMs ?? 5_000;
    for (const [name, value] of [
      ["pollIntervalMs", this.pollIntervalMs],
      ["idlePollIntervalMs", this.idlePollIntervalMs],
      ["failureBackoffMs", this.failureBackoffMs]
    ] as const) {
      if (!Number.isSafeInteger(value) || value < 10 || value > 300_000) {
        throw new TypeError(`${name} must be between 10 and 300000 milliseconds`);
      }
    }
  }

  getHealth(): GitHubAppWorkerRuntimeHealth {
    return {
      state: this.state,
      activeCycle: this.activeCycle,
      cyclesCompleted: this.cyclesCompleted,
      consecutiveErrors: this.consecutiveErrors,
      ...(this.lastCycleAt ? { lastCycleAt: this.lastCycleAt } : {}),
      ...(this.lastResult ? { lastResult: this.lastResult } : {})
    };
  }

  start(): void {
    if (this.state === "running") return;
    if (this.state === "stopping") throw new Error("Worker runtime is stopping");
    if (this.state === "failed") throw new Error("Worker runtime failed and cannot be restarted");
    if (this.loopPromise) throw new Error("Worker runtime loop has not settled");

    this.controller = new AbortController();
    this.state = "running";
    this.loopPromise = this.runLoop(this.controller.signal).catch(() => {
      this.state = "failed";
    }).finally(() => {
      this.activeCycle = false;
      this.controller = undefined;
      this.loopPromise = undefined;
      if (this.state !== "failed") this.state = "stopped";
    });
  }

  stop(): Promise<void> {
    if (this.state === "stopped") return Promise.resolve();
    if (this.state === "failed") return Promise.reject(new Error("Worker runtime failed"));
    if (this.state === "running") this.state = "stopping";
    this.controller?.abort();
    return this.loopPromise ?? Promise.resolve();
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let delay = this.pollIntervalMs;
      this.activeCycle = true;
      try {
        const result = await this.options.worker.processNext();
        this.lastResult = result;
        this.lastCycleAt = new Date().toISOString();
        this.cyclesCompleted += 1;
        this.consecutiveErrors = 0;

        if (result.status === "idle") {
          delay = this.idlePollIntervalMs;
        } else if (result.status === "retryable-failure" ||
                   result.status === "terminal-publication-failed" ||
                   result.status === "lease-lost") {
          delay = this.failureBackoffMs;
        }
      } catch {
        this.lastCycleAt = new Date().toISOString();
        this.cyclesCompleted += 1;
        this.consecutiveErrors += 1;
        delay = this.failureBackoffMs;
        try {
          this.options.onCycleError?.("worker_cycle_error");
        } catch {
          // Telemetry callbacks must not terminate the worker loop.
        }
      } finally {
        this.activeCycle = false;
      }

      if (!signal.aborted) await wait(delay, signal);
    }
  }
}

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal.addEventListener("abort", finish, { once: true });
  });
}
