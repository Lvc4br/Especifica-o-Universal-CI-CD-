import { performance } from "node:perf_hooks";
import { signWorkerHeartbeatRequest } from "./worker-heartbeat-client.js";

export interface WorkerHeartbeatTransport {
  post(request: ReturnType<typeof signWorkerHeartbeatRequest>, signal?: AbortSignal): Promise<WorkerHeartbeatResponse>;
}

/** Marks a heartbeat transport failure that is safe to retry within the lease window. */
export class WorkerHeartbeatTransportError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "WorkerHeartbeatTransportError";
  }
}

export type WorkerHeartbeatResponse =
  | { status: "renewed"; leaseExpiresAt: string; serverNow: string; leaseGeneration: number }
  | { status: "stale" }
  | { status: "replay" };

export interface WorkerRuntimeClock {
  monotonicNow(): number;
  sleep(milliseconds: number, signal: AbortSignal): Promise<void>;
}

export interface WorkerServerTimeAnchor {
  serverNow: string;
  monotonicNow: number;
}

export interface WorkerHeartbeatRuntimeOptions {
  workerId: string;
  secret: string;
  jobId: string;
  leaseGeneration: number;
  initialLeaseExpiresAt: string;
  serverTimeAnchor: WorkerServerTimeAnchor;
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
 * Keeps a single fenced job lease alive. Server wall time is estimated from
 * the PostgreSQL timestamp captured at dispatch plus monotonic elapsed time.
 * Each successful renewal re-anchors that estimate to PostgreSQL again, retaining the request-send monotonic instant so network latency biases the estimate forward.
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
  let serverNowAnchor = Date.parse(options.serverTimeAnchor.serverNow);
  let monotonicAnchor = options.serverTimeAnchor.monotonicNow;
  let lastMonotonic = monotonicAnchor;
  let retryImmediately = false;

  const readServerNow = (): number | undefined => {
    const monotonic = clock.monotonicNow();
    if (!Number.isFinite(monotonic) || monotonic < lastMonotonic) return undefined;
    lastMonotonic = monotonic;
    return serverNowAnchor + (monotonic - monotonicAnchor);
  };

  while (!options.signal.aborted) {
    const estimatedServerNow = readServerNow();
    if (estimatedServerNow === undefined) return lose(options, "lease-expired");
    const safeWindowMs = leaseExpiresAt - estimatedServerNow - safetyMarginMs;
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

    const requestNow = readServerNow();
    if (requestNow === undefined) return lose(options, "lease-expired");
    const requestMonotonic = lastMonotonic;
    const request = signWorkerHeartbeatRequest({
      workerId: options.workerId,
      secret: options.secret,
      jobId: options.jobId,
      leaseGeneration: options.leaseGeneration,
      now: () => requestNow
    });

    let response: WorkerHeartbeatResponse;
    try {
      response = await options.transport.post(request, options.signal);
    } catch (error) {
      // Only explicitly classified transport failures are retryable. Protocol,
      // local clock and programming errors must never extend an unproven lease.
      if (!(error instanceof WorkerHeartbeatTransportError)) throw error;
      if (options.signal.aborted) return { status: "cancelled" };
      const retryServerNow = readServerNow();
      if (retryServerNow === undefined) return lose(options, "lease-expired");
      const retryWindowMs = leaseExpiresAt - retryServerNow - safetyMarginMs;
      if (retryWindowMs <= 0) return lose(options, "lease-expired");
      retryImmediately = true;
      try {
        await clock.sleep(Math.min(retryIntervalMs, retryWindowMs), options.signal);
      } catch (sleepError) {
        if (options.signal.aborted) return { status: "cancelled" };
        throw sleepError;
      }
      continue;
    }

    if (options.signal.aborted) return { status: "cancelled" };
    if (!response || typeof response !== "object") return lose(options, "lease-expired");
    if (response.status === "stale") return lose(options, "stale");
    if (response.status === "replay") return lose(options, "replay");
    if (response.status !== "renewed") return lose(options, "lease-expired");
    if (response.leaseGeneration !== options.leaseGeneration) {
      return lose(options, "generation-mismatch");
    }

    const nextExpiry = parseCanonicalIsoTimestamp(response.leaseExpiresAt);
    const responseServerNow = parseCanonicalIsoTimestamp(response.serverNow);
    const monotonicAtResponse = clock.monotonicNow();
    if (!Number.isFinite(monotonicAtResponse) || monotonicAtResponse < lastMonotonic) {
      return lose(options, "lease-expired");
    }
    const estimatedAtResponse = serverNowAnchor + (monotonicAtResponse - monotonicAnchor);
    if (nextExpiry === undefined || responseServerNow === undefined ||
        responseServerNow < estimatedAtResponse - 5_000 ||
        nextExpiry <= responseServerNow + safetyMarginMs) {
      return lose(options, "lease-expired");
    }

    // Keep the request-send monotonic instant as the anchor. The DB timestamp
    // was produced after the request left this process; adding the full elapsed
    // time since send deliberately biases the estimate forward, never backward.
    lastMonotonic = monotonicAtResponse;
    serverNowAnchor = responseServerNow;
    monotonicAnchor = requestMonotonic;
    leaseExpiresAt = nextExpiry;
  }
  return { status: "cancelled" };
}

function lose(
  options: WorkerHeartbeatRuntimeOptions,
  reason: "stale" | "replay" | "lease-expired" | "generation-mismatch"
): WorkerHeartbeatLoopResult {
  try {
    options.onLeaseLost?.(reason);
  } catch {
    // Observability cannot override the authoritative lease-loss result.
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
  if (!options.serverTimeAnchor ||
      parseCanonicalIsoTimestamp(options.serverTimeAnchor.serverNow) === undefined ||
      !Number.isFinite(options.serverTimeAnchor.monotonicNow)) {
    throw new TypeError("serverTimeAnchor must contain a canonical server timestamp and finite monotonic timestamp");
  }
  if (!options.transport || typeof options.transport.post !== "function") {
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
  monotonicNow: () => performance.now(),
  sleep: (milliseconds, signal) => new Promise(resolve => {
    if (signal.aborted) return resolve();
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
  })
};
