import {
  handleWorkerArtifactHttpRequest
} from "./worker-artifact-http-adapter.js";
import type { WorkerArtifactIngressOptions } from "./worker-artifact-ingress.js";
import {
  renewWorkerHeartbeat,
  WORKER_HEARTBEAT_PATH
} from "./worker-heartbeat.js";
import type { WorkerHeartbeatOptions } from "./worker-heartbeat.js";
import type { WorkerAuthenticationInput } from "./worker-authentication.js";
import { WorkerAuthenticationError } from "./worker-authentication.js";

export interface WorkerHttpRoutesOptions {
  artifact: WorkerArtifactIngressOptions;
  heartbeat: WorkerHeartbeatOptions;
  maxHeartbeatBodyBytes?: number;
}

/**
 * Single Fetch API router for trusted worker endpoints.
 * The deployment host must register this handler behind HTTPS and inject
 * independently configured artifact/heartbeat dependencies.
 */
export async function handleWorkerHttpRequest(
  request: Request,
  options: WorkerHttpRoutesOptions
): Promise<Response> {
  const path = rawPath(request.url);
  if (path === "/api/v1/worker/artifacts") {
    return handleWorkerArtifactHttpRequest(request, options.artifact);
  }
  if (path !== WORKER_HEARTBEAT_PATH || request.method !== "POST") {
    return response(404, { status: "error", code: "not_found" });
  }
  let url: URL;
  try { url = new URL(request.url); } catch {
    return response(400, { status: "error", code: "invalid_request_url" });
  }
  if (url.protocol !== "https:" || url.search || url.hash || rawPath(request.url) !== url.pathname) {
    return response(400, { status: "error", code: "invalid_route" });
  }
  const maxBytes = options.maxHeartbeatBodyBytes ?? 16 * 1024;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024) {
    return response(500, { status: "error", code: "server_configuration_error" });
  }
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("content-type") ?? "")) {
    return response(415, { status: "error", code: "unsupported_media_type" });
  }
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    return response(Number(declared) > maxBytes ? 413 : 400, { status: "error", code: "invalid_content_length" });
  }
  let rawBody: Uint8Array;
  try { rawBody = await boundedBody(request.body, maxBytes); } catch {
    return response(413, { status: "error", code: "body_too_large" });
  }
  if (declared !== null && Number(declared) !== rawBody.byteLength) {
    return response(400, { status: "error", code: "content_length_mismatch" });
  }
  const auth = readAuthentication(request, rawBody);
  if (!auth) return response(401, { status: "error", code: "unauthorized" });
  try {
    const result = await renewWorkerHeartbeat(auth, options.heartbeat);
    if (result.status === "renewed") return response(200, result);
    return response(409, result);
  } catch (error) {
    if (error instanceof RangeError) return response(413, { status: "error", code: "body_too_large" });
    if (error instanceof WorkerAuthenticationError) return response(401, { status: "error", code: "unauthorized" });
    if (error instanceof TypeError) return response(400, { status: "error", code: "invalid_request" });
    return response(500, { status: "error", code: "internal_error" });
  }
}

function readAuthentication(request: Request, rawBody: Uint8Array): WorkerAuthenticationInput | undefined {
  const workerId = request.headers.get("x-uci-worker-id");
  const timestamp = request.headers.get("x-uci-worker-timestamp");
  const nonce = request.headers.get("x-uci-worker-nonce");
  const signature = request.headers.get("x-uci-worker-signature");
  if (!workerId || !timestamp || !nonce || !signature) return undefined;
  return { workerId, method: request.method, path: WORKER_HEARTBEAT_PATH, timestamp, nonce, signature, rawBody };
}

function rawPath(value: string): string | undefined {
  const marker = value.indexOf("://");
  if (marker < 0) return undefined;
  const start = value.indexOf("/", marker + 3);
  const query = value.indexOf("?", marker + 3);
  const hash = value.indexOf("#", marker + 3);
  if (start < 0 || (query >= 0 && query < start) || (hash >= 0 && hash < start)) return "/";
  const ends = [query, hash].filter(x => x >= 0);
  return value.slice(start, ends.length ? Math.min(...ends) : value.length);
}

async function boundedBody(body: ReadableStream<Uint8Array> | null, limit: number): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        try { await reader.cancel(); } catch { /* preserve limit failure */ }
        throw new RangeError("body too large");
      }
      chunks.push(part.value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

function response(status: number, payload: object): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}
