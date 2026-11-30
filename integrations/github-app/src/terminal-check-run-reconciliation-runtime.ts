import type { TerminalCheckRunReconciliationResult } from "./terminal-check-run-reconciler.js";

export interface TerminalCheckRunReconcilerProcess {
  reconcileBatch(): Promise<TerminalCheckRunReconciliationResult>;
}

export type TerminalCheckRunReconciliationRuntimeState = "stopped" | "running" | "stopping" | "failed";

export interface TerminalCheckRunReconciliationRuntimeOptions {
  reconciler: TerminalCheckRunReconcilerProcess;
  pollIntervalMs?: number;
  idlePollIntervalMs?: number;
  failureBackoffMs?: number;
  onCycleError?: (code: "terminal_reconciliation_cycle_error") => void;
}

export interface TerminalCheckRunReconciliationRuntimeHealth {
  state: TerminalCheckRunReconciliationRuntimeState;
  activeCycle: boolean;
  cyclesCompleted: number;
  consecutiveErrors: number;
  lastCycleAt?: string;
  lastResult?: TerminalCheckRunReconciliationResult;
}

/** Explicitly started polling lifecycle for terminal Check Run reconciliation. */
export class TerminalCheckRunReconciliationRuntime {
  private state: TerminalCheckRunReconciliationRuntimeState = "stopped";
  private activeCycle = false;
  private cyclesCompleted = 0;
  private consecutiveErrors = 0;
  private lastCycleAt: string | undefined;
  private lastResult: TerminalCheckRunReconciliationResult | undefined;
  private controller: AbortController | undefined;
  private loopPromise: Promise<void> | undefined;
  private readonly pollIntervalMs: number;
  private readonly idlePollIntervalMs: number;
  private readonly failureBackoffMs: number;

  constructor(private readonly options: TerminalCheckRunReconciliationRuntimeOptions) {
    if (!options || !options.reconciler ||
        typeof options.reconciler.reconcileBatch !== "function") {
      throw new TypeError("reconciler.reconcileBatch is required");
    }
    this.pollIntervalMs = options.pollIntervalMs ?? 5_000;
    this.idlePollIntervalMs = options.idlePollIntervalMs ?? 30_000;
    this.failureBackoffMs = options.failureBackoffMs ?? 15_000;
    for (const [name, value] of [
      ["pollIntervalMs", this.pollIntervalMs],
      ["idlePollIntervalMs", this.idlePollIntervalMs],
      ["failureBackoffMs", this.failureBackoffMs]
    ] as const) {
      if (!Number.isSafeInteger(value) || value < 100 || value > 900_000) {
        throw new TypeError(`${name} must be between 100 and 900000 milliseconds`);
      }
    }
  }

  getHealth(): TerminalCheckRunReconciliationRuntimeHealth {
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
    if (this.state === "stopping") throw new Error("Reconciliation runtime is stopping");
    if (this.state === "failed") throw new Error("Reconciliation runtime failed and cannot be restarted");
    if (this.loopPromise) throw new Error("Reconciliation runtime loop has not settled");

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
    if (this.state === "failed") return Promise.reject(new Error("Reconciliation runtime failed"));
    if (this.state === "running") this.state = "stopping";
    this.controller?.abort();
    return this.loopPromise ?? Promise.resolve();
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let delay = this.pollIntervalMs;
      this.activeCycle = true;
      try {
        const result = await this.options.reconciler.reconcileBatch();
        this.lastResult = result;
        this.lastCycleAt = new Date().toISOString();
        this.cyclesCompleted += 1;
        this.consecutiveErrors = 0;
        if (result.attempted === 0) delay = this.idlePollIntervalMs;
        else if (result.failed > 0) delay = this.failureBackoffMs;
      } catch {
        this.lastCycleAt = new Date().toISOString();
        this.cyclesCompleted += 1;
        this.consecutiveErrors += 1;
        delay = this.failureBackoffMs;
        try {
          this.options.onCycleError?.("terminal_reconciliation_cycle_error");
        } catch {
          // Telemetry must not stop reconciliation.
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
