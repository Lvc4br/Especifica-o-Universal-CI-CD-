import {
  acceptWorkerQualityGateArtifact,
  WorkerArtifactAuthenticationError,
  WorkerArtifactIngressError
} from "./worker-artifact-ingress.js";
import type { WorkerArtifactIngressOptions } from "./worker-artifact-ingress.js";
import type { WorkerAuthenticationInput } from "./worker-authentication.js";

const DEFAULT_MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_BODY_BYTES = 10 * 1024 * 1024;

/**
 * Web Fetch API adapter for Vercel/serverless hosts. The host must terminate
 * TLS, preserve the original URL path and pass the untouched Request body.
 * This function does not register a route or create runtime dependencies.
 */
export async function handleWorkerArtifactHttpRequest(
  request: Request,
  options: WorkerArtifactIngressOptions
): Promise<Response> {
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1 || maxBodyBytes > MAX_BODY_BYTES) {
    return jsonResponse(500, { status: "error", code: "server_configuration_error" });
  }

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return jsonResponse(400, { status: "error", code: "invalid_request_url" });
  }
  const rawPath = extractRawPath(request.url);
  if (url.protocol !== "https:") {
    return jsonResponse(400, { status: "error", code: "https_required" });
  }
  if (typeof rawPath !== "string" ||
      request.method !== "POST" ||
      url.search.length > 0 ||
      url.hash.length > 0 ||
      rawPath !== url.pathname ||
      url.pathname !== "/api/v1/worker/artifacts") {
    return jsonResponse(404, { status: "error", code: "not_found" });
  }

  const contentType = request.headers.get("content-type") ?? "";
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType)) {
    return jsonResponse(415, { status: "error", code: "unsupported_media_type" });
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    if (!/^\d+$/.test(declaredLength)) {
      return jsonResponse(400, { status: "error", code: "invalid_content_length" });
    }
    if (Number(declaredLength) > maxBodyBytes) {
      return jsonResponse(413, { status: "error", code: "body_too_large" });
    }
  }

  let rawBody: Uint8Array;
  try {
    rawBody = await readBoundedBody(request.body, maxBodyBytes);
  } catch (error) {
    if (error instanceof RangeError) {
      return jsonResponse(413, { status: "error", code: "body_too_large" });
    }
    return jsonResponse(400, { status: "error", code: "body_read_failed" });
  }
  if (declaredLength !== null && Number(declaredLength) !== rawBody.byteLength) {
    return jsonResponse(400, { status: "error", code: "content_length_mismatch" });
  }

  const workerId = request.headers.get("x-uci-worker-id");
  const timestamp = request.headers.get("x-uci-worker-timestamp");
  const nonce = request.headers.get("x-uci-worker-nonce");
  const signature = request.headers.get("x-uci-worker-signature");
  if (!workerId || !timestamp || !nonce || !signature) {
    return jsonResponse(401, { status: "error", code: "unauthorized" });
  }

  const authentication: WorkerAuthenticationInput = {
    workerId,
    method: request.method,
    path: rawPath,
    timestamp,
    nonce,
    signature,
    rawBody
  };

  try {
    const result = await acceptWorkerQualityGateArtifact(authentication, options);
    if (result === "accepted") return jsonResponse(202, { status: result });
    if (result === "duplicate") return jsonResponse(200, { status: result });
    return jsonResponse(409, { status: result });
  } catch (error) {
    if (error instanceof WorkerArtifactAuthenticationError) {
      return jsonResponse(401, { status: "error", code: "unauthorized" });
    }
    if (error instanceof WorkerArtifactIngressError) {
      const status = error.code === "invalid_route" ? 404 :
        error.code === "invalid_artifact" ? 422 : 400;
      return jsonResponse(status, { status: "error", code: error.code });
    }
    if (error instanceof RangeError) {
      return jsonResponse(413, { status: "error", code: "body_too_large" });
    }
    if (error instanceof TypeError) {
      return jsonResponse(400, { status: "error", code: "invalid_request" });
    }
    return jsonResponse(500, { status: "error", code: "internal_error" });
  }
}

async function readBoundedBody(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number
): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try { await reader.cancel(); } catch { /* preserve size error */ }
        throw new RangeError("Worker request body exceeds the configured limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function extractRawPath(requestUrl: string): string | undefined {
  const scheme = requestUrl.indexOf("://");
  if (scheme < 0) return undefined;
  const authorityStart = scheme + 3;
  const pathStart = requestUrl.indexOf("/", authorityStart);
  const queryStart = requestUrl.indexOf("?", authorityStart);
  const hashStart = requestUrl.indexOf("#", authorityStart);
  if (pathStart < 0 || (queryStart >= 0 && queryStart < pathStart) ||
      (hashStart >= 0 && hashStart < pathStart)) return "/";
  const ends = [queryStart, hashStart].filter(value => value >= 0);
  const end = ends.length > 0 ? Math.min(...ends) : requestUrl.length;
  return requestUrl.slice(pathStart, end);
}

function jsonResponse(status: number, payload: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });
}
