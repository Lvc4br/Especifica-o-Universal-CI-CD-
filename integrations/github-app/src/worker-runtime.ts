import { signWorkerHeartbeatRequest } from "./worker-heartbeat-client.js";

export interface WorkerHeartbeatTransport {
  post(request: ReturnType<typeof signWorkerHeartbeatRequest>, signal?: AbortSignal): Promise<WorkerHeartbeatResponse>;
}

export type WorkerHeartbeatResponse =
  | { status: "renewed"; leaseExpiresAt: string; leaseGeneration: number }
  | { status: "stale" }
  | { status: "replay" };

export interface WorkerRuntimeClock {
  now(): number;
  sleep(milliseconds: number, signal: AbortSignal): Promise<void>;
}

export interface WorkerHeartbeatRuntimeOptions {
  workerId: string;
  secret: string;
  jobId: string;
  leaseGeneration: number;
  initialLeaseExpiresAt: string;\n  serverTimeAnchor: { serverNow: string; monotonicNow: number };
  transport: WorkerHeartbeatTransport;
  signal: AbortSignal;
  heartbeatIntervalMs?: number;
  retryIntervalMs?: number;
  safetyMarginMs?: number;
  clock?: WorkerRuntimeClock;
  onLeaseLost?: (reason: "stale" | "replay" | "lease-expired" | "generation-mismatch") => void;
}

export type WorkerHeartbeatLoopResult =
  | { status: "cancelled" }
  | { status: "lease-lost"; reason: "stale" | "replay" | "lease-expired" | "generation-mismatch" };

/**
 * Keeps a single fenced job lease alive. Network failures are retried only
 * while enough lease time remains; stale/replayed responses fail closed.
 * This loop never checks out code, launches commands, or exposes credentials
 * to a job process. The host owns transport, secret delivery and cancellation.
 */
export async function runWorkerHeartbeatLoop(
  options: WorkerHeartbeatRuntimeOptions
): Promise<WorkerHeartbeatLoopResult> {
  validateOptions(options);
  const clock = options.clock ?? systemClock;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 30_000;
  const retryIntervalMs = options.retryIntervalMs ?? 5_000;
  const safetyMarginMs = options.safetyMarginMs ?? 15_000;
  let leaseExpiresAt = Date.parse(options.initialLeaseExpiresAt);
  let retryImmediately = false;

  while (!options.signal.aborted) {
    const estimatedServerNow = readServerNow();\n    if (estimatedServerNow === undefined) return lose(options, "lease-expired");\n    const remainingMs = leaseExpiresAt - estimatedServerNow;
    const safeWindowMs = remainingMs - safetyMarginMs;
    if (safeWindowMs <= 0) return lose(options, "lease-expired");

    const waitMs = retryImmediately ? 0 : Math.min(heartbeatIntervalMs, safeWindowMs);
    retryImmediately = false;
    if (waitMs > 0) {
      try {
        await clock.sleep(waitMs, options.signal);
      } catch (error) {
        if (options.signal.aborted) return { status: "cancelled" };
        throw error;
      }
    }
    if (options.signal.aborted) return { status: "cancelled" };

    const request = signWorkerHeartbeatRequest({
      workerId: options.workerId,
      secret: options.secret,
      jobId: options.jobId,
      leaseGeneration: options.leaseGeneration,
      now: clock.now
    });

    try {
      const response = await options.transport.post(request, options.signal);
      if (response.status === "stale") return lose(options, "stale");
      if (response.status === "replay") return lose(options, "replay");
      if (response.leaseGeneration !== options.leaseGeneration) {
        return lose(options, "generation-mismatch");
      }
      const nextExpiry = parseCanonicalIsoTimestamp(response.leaseExpiresAt);
      if (nextExpiry === undefined || nextExpiry <= clock.now() + safetyMarginMs) {
        return lose(options, "lease-expired");
      }
      leaseExpiresAt = nextExpiry;
    } catch (error) {
      if (options.signal.aborted) return { status: "cancelled" };
      const retryServerNow = readServerNow();\n      if (retryServerNow === undefined) return lose(options, "lease-expired");\n      const retryWindowMs = leaseExpiresAt - retryServerNow - safetyMarginMs;
      if (retryWindowMs <= 0) return lose(options, "lease-expired");
      retryImmediately = true;
      try {
        await clock.sleep(Math.min(retryIntervalMs, retryWindowMs), options.signal);
      } catch (sleepError) {
        if (options.signal.aborted) return { status: "cancelled" };
        throw sleepError;
      }
    }
  }
  return { status: "cancelled" };
}

function lose(
  options: WorkerHeartbeatRuntimeOptions,
  reason: "stale" | "replay" | "lease-expired" | "generation-mismatch"
): WorkerHeartbeatLoopResult {
  // Notification hooks are observational: they must never override the fenced
  // lease-loss result or prevent the caller from terminating the task.
  try {
    options.onLeaseLost?.(reason);
  } catch {
    // Preserve the authoritative lease-loss outcome even if host telemetry fails.
  }
  return { status: "lease-lost", reason };
}

function validateOptions(options: WorkerHeartbeatRuntimeOptions): void {
  if (!options || typeof options !== "object") throw new TypeError("worker runtime options are required");
  if (typeof options.workerId !== "string" || !options.workerId.trim() || options.workerId.length > 128) {
    throw new TypeError("workerId is invalid");
  }
  if (typeof options.secret !== "string" || options.secret.length < 32) {
    throw new TypeError("worker secret must contain at least 32 characters");
  }
  if (typeof options.jobId !== "string" || !options.jobId.trim() || options.jobId.length > 256) {
    throw new TypeError("jobId is invalid");
  }
  if (!Number.isSafeInteger(options.leaseGeneration) || options.leaseGeneration < 1) {
    throw new TypeError("leaseGeneration must be a positive safe integer");
  }
  if (parseCanonicalIsoTimestamp(options.initialLeaseExpiresAt) === undefined) {
    throw new TypeError("initialLeaseExpiresAt must be a canonical ISO-8601 UTC timestamp");
  }
  if (!options.serverTimeAnchor ||\n      parseCanonicalIsoTimestamp(options.serverTimeAnchor.serverNow) === undefined ||\n      !Number.isFinite(options.serverTimeAnchor.monotonicNow)) {\n    throw new TypeError("serverTimeAnchor must contain a canonical server timestamp and finite monotonic timestamp");\n  }\n  if (!options.transport || typeof options.transport.post !== "function") {
    throw new TypeError("heartbeat transport is required");
  }
  if (!options.signal || typeof options.signal.aborted !== "boolean") {
    throw new TypeError("AbortSignal is required");
  }
  for (const [name, value, fallback, min, max] of [
    ["heartbeatIntervalMs", options.heartbeatIntervalMs, 30_000, 100, 300_000],
    ["retryIntervalMs", options.retryIntervalMs, 5_000, 50, 60_000],
    ["safetyMarginMs", options.safetyMarginMs, 15_000, 1_000, 120_000]
  ] as const) {
    const resolved = value ?? fallback;
    if (!Number.isSafeInteger(resolved) || resolved < min || resolved > max) {
      throw new TypeError(name + " is outside its allowed bounds");
    }
  }
}

function parseCanonicalIsoTimestamp(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value) return undefined;
  return timestamp;
}

const systemClock: WorkerRuntimeClock = {
  now: () => Date.now(),
  sleep: (milliseconds, signal) => new Promise((resolve, reject) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      resolve();
    };
    function done(): void {
      cleanup();
      resolve();
    }
    function cleanup(): void {
      signal.removeEventListener("abort", onAbort);
    }
    signal.addEventListener("abort", onAbort, { once: true });
  })
};
