import type { IncomingMessage, ServerResponse } from "node:http";
import { handleRawGitHubWebhookHttpRequest } from "./github-webhook-http-adapter.js";
import type { GitHubAppRuntime } from "./github-app-runtime.js";

export interface GitHubWebhookNodeHandlerOptions {
  path?: string;
  maxBodyBytes?: number;
}

function sendJson(response: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  response.statusCode = statusCode;
  response.setHeader("content-type", "application/json; charset=utf-8");
  response.setHeader("cache-control", "no-store");
  response.end(JSON.stringify(body));
}

/**
 * Creates a Node HTTP request handler but does not create or listen on a server.
 * The handler captures bounded raw bytes before any JSON parser and delegates
 * signature verification/intake to the runtime adapter.
 */
export function createGitHubWebhookNodeHandler(
  runtime: Pick<GitHubAppRuntime, "handleWebhook">,
  options: GitHubWebhookNodeHandlerOptions = {}
): (request: IncomingMessage, response: ServerResponse) => Promise<void> {
  const path = options.path ?? "/webhooks/github";
  const maxBodyBytes = options.maxBodyBytes ?? 2 * 1024 * 1024;
  if (typeof path !== "string" || !/^\/[A-Za-z0-9/_-]{1,120}$/.test(path)) {
    throw new TypeError("Webhook route path is invalid");
  }
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1 || maxBodyBytes > 10 * 1024 * 1024) {
    throw new TypeError("maxBodyBytes must be between 1 byte and 10 MB");
  }

  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const requestPath = request.url?.split("?", 1)[0];
    if (requestPath !== path) {
      request.resume();
      sendJson(response, 404, { ok: false, errorCode: "not_found" });
      return;
    }
    if (request.method !== "POST") {
      request.resume();
      response.setHeader("allow", "POST");
      sendJson(response, 405, { ok: false, errorCode: "method_not_allowed" });
      return;
    }

    const contentLength = request.headers["content-length"];
    if (Array.isArray(contentLength) ||
        (contentLength !== undefined && !/^\d+$/.test(contentLength))) {
      request.resume();
      sendJson(response, 400, { ok: false, errorCode: "invalid_content_length" });
      return;
    }
    if (typeof contentLength === "string" && Number(contentLength) > maxBodyBytes) {
      request.resume();
      sendJson(response, 413, { ok: false, errorCode: "payload_too_large" });
      return;
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    try {
      for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += buffer.byteLength;
        if (totalBytes > maxBodyBytes) {
          chunks.length = 0;
          request.resume();
          sendJson(response, 413, { ok: false, errorCode: "payload_too_large" });
          return;
        }
        chunks.push(buffer);
      }
    } catch {
      if (!response.headersSent && !response.destroyed) {
        sendJson(response, 400, { ok: false, errorCode: "body_read_failed" });
      } else if (!response.destroyed) {
        response.destroy();
      }
      return;
    }

    const rawBody = Buffer.concat(chunks, totalBytes);
    const result = await handleRawGitHubWebhookHttpRequest(runtime, {
      rawBody,
      headers: request.headers
    });
    response.statusCode = result.statusCode;
    response.setHeader("content-type", "application/json; charset=utf-8");
    response.setHeader("cache-control", "no-store");
    response.end(JSON.stringify(result.body));
  };
}
