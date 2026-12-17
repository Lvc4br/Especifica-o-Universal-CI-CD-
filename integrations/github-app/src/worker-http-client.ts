import { WorkerHeartbeatTransportError, type WorkerHeartbeatTransport, type WorkerHeartbeatResponse } from "./worker-runtime.js";
import type { SignedWorkerArtifactRequest } from "./worker-artifact-client.js";
import type { WorkerArtifactIngressStatus } from "./worker-artifact-ingress.js";
import { WORKER_ARTIFACT_INGRESS_PATH } from "./worker-artifact-ingress.js";
import { WORKER_HEARTBEAT_PATH } from "./worker-heartbeat.js";

const DEFAULT_MAX_RESPONSE_BYTES = 16 * 1024;
const MAX_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MAX_REQUEST_TIMEOUT_MS = 300_000;

export interface WorkerHttpClientOptions {
  /** HTTPS origin only; route paths are fixed by this package. */
  baseUrl: string;
  fetch?: typeof fetch;
  maxResponseBytes?: number;
  /** Hard deadline for the complete request and bounded response read. */
  requestTimeoutMs?: number;
}

export interface WorkerArtifactTransport {
  submit(request: SignedWorkerArtifactRequest, signal?: AbortSignal): Promise<WorkerArtifactIngressStatus>;
}

/**
 * Creates the worker's heartbeat HTTP transport. It sends only the signed
 * request bytes/headers, rejects redirects, bounds response reads and accepts
 * only the server's documented response shapes.
 */
export function createFetchWorkerHeartbeatTransport(
  options: WorkerHttpClientOptions
): WorkerHeartbeatTransport {
  const config = validateOptions(options);
  return {
    async post(request, signal): Promise<WorkerHeartbeatResponse> {
      if (!request || request.method !== "POST" || request.path !== WORKER_HEARTBEAT_PATH ||
          !(request.rawBody instanceof Uint8Array)) {
        throw new TypeError("signed heartbeat request is invalid");
      }
      const requestSignal = createRequestSignal(signal, config.requestTimeoutMs);
      let response: Response;
      try {
        response = await config.fetchImpl(buildEndpoint(config.baseUrl, WORKER_HEARTBEAT_PATH), {
          method: "POST",
          headers: request.headers,
          body: copyRequestBody(request.rawBody),
          redirect: "error",
          cache: "no-store",
          signal: requestSignal.signal
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        if (requestSignal.timeoutSignal.aborted || !signal?.aborted) {
          throw new WorkerHeartbeatTransportError("Worker heartbeat request failed at the transport layer");
        }
        throw error;
      }
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        try { await response.body?.cancel(); } catch { /* preserve retry classification */ }
        throw new WorkerHeartbeatTransportError("Worker heartbeat endpoint returned a retryable HTTP status (" + response.status + ")");
      }
      let payload: unknown;
      try {
        payload = await readJsonResponse(response, config.maxResponseBytes);
      } catch (error) {
        if (signal?.aborted) throw error;
        if (requestSignal.timeoutSignal.aborted) {
          throw new WorkerHeartbeatTransportError("Worker heartbeat response timed out at the transport layer");
        }
        throw error;
      }
      if (response.status === 200 && isRecord(payload) && payload.status === "renewed" &&
          isCanonicalIsoTimestamp(payload.leaseExpiresAt) &&
          isCanonicalIsoTimestamp(payload.serverNow) &&
          Number.isSafeInteger(payload.leaseGeneration) && Number(payload.leaseGeneration) > 0) {
        return {
          status: "renewed",
          leaseExpiresAt: payload.leaseExpiresAt,
          serverNow: payload.serverNow,
          leaseGeneration: Number(payload.leaseGeneration)
        };
      }
      if (response.status === 409 && isRecord(payload) &&
          (payload.status === "stale" || payload.status === "replay")) {
        return { status: payload.status };
      }
      throw new Error("Worker heartbeat endpoint returned an unexpected HTTP response (" + response.status + ")");
    }
  };
}

/**
 * Creates the worker's authenticated artifact-upload transport. The signed
 * raw body is sent unchanged. Redirects and unexpected response bodies fail
 * closed; no GitHub or control-plane credentials are added by this client.
 */
export function createFetchWorkerArtifactTransport(
  options: WorkerHttpClientOptions
): WorkerArtifactTransport {
  const config = validateOptions(options);
  return {
    async submit(request, signal): Promise<WorkerArtifactIngressStatus> {
      if (!request || request.method !== "POST" || request.path !== WORKER_ARTIFACT_INGRESS_PATH ||
          !(request.rawBody instanceof Uint8Array)) {
        throw new TypeError("signed artifact request is invalid");
      }
      const requestSignal = createRequestSignal(signal, config.requestTimeoutMs);
      let response: Response;
      try {
        response = await config.fetchImpl(buildEndpoint(config.baseUrl, WORKER_ARTIFACT_INGRESS_PATH), {
        method: "POST",
        headers: request.headers,
        body: copyRequestBody(request.rawBody),
        redirect: "error",
        cache: "no-store",
          signal: requestSignal.signal
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        if (requestSignal.timeoutSignal.aborted) throw new Error("Worker artifact request timed out");
        throw error;
      }
      let payload: unknown;
      try {
        payload = await readJsonResponse(response, config.maxResponseBytes);
      } catch (error) {
        if (signal?.aborted) throw error;
        if (requestSignal.timeoutSignal.aborted) throw new Error("Worker artifact response timed out");
        throw error;
      }
      if ((response.status === 202 || response.status === 200) && isRecord(payload) &&
          (payload.status === "accepted" || payload.status === "duplicate")) {
        return payload.status;
      }
      if (response.status === 409 && isRecord(payload) &&
          (payload.status === "stale" || payload.status === "replay" || payload.status === "superseded")) {
        return payload.status;
      }
      throw new Error("Worker artifact endpoint returned an unexpected HTTP response (" + response.status + ")");
    }
  };
}

function validateOptions(options: WorkerHttpClientOptions): {
  baseUrl: URL;
  fetchImpl: typeof fetch;
  maxResponseBytes: number;
  requestTimeoutMs: number;
} {
  if (!options || typeof options.baseUrl !== "string") {
    throw new TypeError("worker API baseUrl is required");
  }
  let baseUrl: URL;
  try { baseUrl = new URL(options.baseUrl); } catch {
    throw new TypeError("worker API baseUrl must be a valid HTTPS origin");
  }
  if (baseUrl.protocol !== "https:" || baseUrl.username || baseUrl.password ||
      baseUrl.pathname !== "/" || baseUrl.search || baseUrl.hash) {
    throw new TypeError("worker API baseUrl must be an HTTPS origin without credentials, path, query or fragment");
  }
  const fetchImpl = options.fetch ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new TypeError("Fetch implementation is required");
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > MAX_RESPONSE_BYTES) {
    throw new RangeError("maxResponseBytes must be between 1 byte and 64 KiB");
  }
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs < 100 || requestTimeoutMs > MAX_REQUEST_TIMEOUT_MS) {
    throw new RangeError("requestTimeoutMs must be between 100 and 300000 milliseconds");
  }
  return { baseUrl, fetchImpl, maxResponseBytes, requestTimeoutMs };
}

function createRequestSignal(externalSignal: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  timeoutSignal: AbortSignal;
} {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return {
    timeoutSignal,
    signal: externalSignal ? AbortSignal.any([externalSignal, timeoutSignal]) : timeoutSignal
  };
}

function copyRequestBody(bytes: Uint8Array): ArrayBuffer {
  // Node Buffer is a Uint8Array subclass but is not accepted as Fetch BodyInit
  // by the DOM typings. Copy into a standalone ArrayBuffer without changing bytes.
  const body = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(body).set(bytes);
  return body;
}

function buildEndpoint(baseUrl: URL, path: string): string {
  return new URL(path, baseUrl).toString();
}

async function readJsonResponse(response: Response, limit: number): Promise<unknown> {
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(response.headers.get("content-type") ?? "")) {
    throw new Error("Worker endpoint returned a non-JSON response");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Worker endpoint returned an empty response");
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > limit) {
        try { await reader.cancel(); } catch { /* preserve size error */ }
        throw new Error("Worker endpoint response exceeded the configured limit");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("Worker endpoint returned malformed JSON");
  }
}

function isCanonicalIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
