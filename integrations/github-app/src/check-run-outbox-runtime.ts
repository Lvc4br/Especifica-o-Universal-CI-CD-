import type { CheckRunOutboxBatchResult } from "./postgres-check-run-outbox.js";

export interface CheckRunOutboxProcessor {
  processBatch(): Promise<CheckRunOutboxBatchResult>;
}

export interface CheckRunOutboxRuntimeOptions {
  processor: CheckRunOutboxProcessor;
  pollIntervalMs?: number;
  signal?: AbortSignal;
  onBatch?: (result: CheckRunOutboxBatchResult) => void | Promise<void>;
  onError?: (error: unknown) => void | Promise<void>;
  sleep?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
}

export interface CheckRunOutboxRuntimeResult {
  batches: number;
  claimed: number;
  delivered: number;
  retried: number;
  stale: number;
  errors: number;
}

/**
 * Sequential host-owned poll loop. It never overlaps batches; shutdown stops
 * future claims and waits for the in-flight batch to settle.
 */
export async function runCheckRunOutboxLoop(
  options: CheckRunOutboxRuntimeOptions
): Promise<CheckRunOutboxRuntimeResult> {
  if (!options?.processor || typeof options.processor.processBatch !== "function") {
    throw new TypeError("outbox processor is required");
  }
  const pollIntervalMs = options.pollIntervalMs ?? 5_000;
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 100 || pollIntervalMs > 300_000) {
    throw new TypeError("pollIntervalMs must be between 100 and 300000 milliseconds");
  }
  const sleep = options.sleep ?? abortableSleep;
  const result: CheckRunOutboxRuntimeResult = {
    batches: 0, claimed: 0, delivered: 0, retried: 0, stale: 0, errors: 0
  };

  while (!options.signal?.aborted) {
    let batch: CheckRunOutboxBatchResult | undefined;
    try {
      batch = await options.processor.processBatch();
      result.batches++;
      result.claimed += batch.claimed;
      result.delivered += batch.delivered;
      result.retried += batch.retried;
      result.stale += batch.stale;
    } catch (error) {
      result.errors++;
      reportError(options, error);
    }

    // Observability callbacks are best-effort and never hold the queue loop
    // open. A slow or broken logger/metrics sink cannot delay another claim.
    if (batch) {
      try {
        const observation = options.onBatch?.(batch);
        if (observation) {
          void Promise.resolve(observation).catch(error => reportError(options, error));
        }
      } catch (error) {
        reportError(options, error);
      }
    }
    if (options.signal?.aborted) break;
    try {
      await sleep(pollIntervalMs, options.signal);
    } catch (error) {
      if (!options.signal?.aborted) throw error;
    }
  }
  return result;
}

function reportError(options: CheckRunOutboxRuntimeOptions, error: unknown): void {
  try {
    const report = options.onError?.(error);
    if (report) {
      void Promise.resolve(report).catch(() => {
        // A telemetry failure must not stop queue processing.
      });
    }
  } catch {
    // A synchronous telemetry failure must not stop queue processing.
  }
}

function abortableSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(finish, milliseconds);
    const onAbort = () => finish();
    function finish(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
