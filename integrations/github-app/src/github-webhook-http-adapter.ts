import type { GitHubAppRuntime, GitHubWebhookRequest } from "./github-app-runtime.js";
import type { WebhookIntakeResult } from "./github-webhook-intake.js";

export interface RawGitHubWebhookHttpRequest {
  rawBody: Uint8Array;
  headers: Readonly<Record<string, string | readonly string[] | undefined>>;
}

export interface GitHubWebhookHttpResponse {
  statusCode: 202 | 400 | 401 | 409 | 413 | 503;
  body: {
    ok: boolean;
    disposition?: WebhookIntakeResult["disposition"];
    errorCode?: string;
  };
}

function singleHeader(
  headers: RawGitHubWebhookHttpRequest["headers"],
  name: string
): string | undefined {
  const values = Object.entries(headers)
    .filter(([key]) => key.toLowerCase() === name)
    .map(([, value]) => value);
  if (values.length !== 1) return undefined;
  const value = values[0];
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length === 1 && typeof value[0] === "string") {
    return value[0];
  }
  return undefined;
}

/**
 * Framework-neutral HTTP boundary for a route that has captured the exact raw
 * request body. It never parses JSON or starts a listener. Mount only after the
 * host has installed bounded raw-body capture and TLS/network controls.
 */
export async function handleRawGitHubWebhookHttpRequest(
  runtime: Pick<GitHubAppRuntime, "handleWebhook">,
  request: RawGitHubWebhookHttpRequest
): Promise<GitHubWebhookHttpResponse> {
  if (!(request?.rawBody instanceof Uint8Array)) {
    return { statusCode: 400, body: { ok: false, errorCode: "raw_body_required" } };
  }
  if (!request.headers || typeof request.headers !== "object") {
    return { statusCode: 400, body: { ok: false, errorCode: "headers_required" } };
  }
  const webhook: GitHubWebhookRequest = {
    rawBody: request.rawBody,
    signature: singleHeader(request.headers, "x-hub-signature-256"),
    deliveryId: singleHeader(request.headers, "x-github-delivery"),
    eventName: singleHeader(request.headers, "x-github-event")
  };

  try {
    const result = await runtime.handleWebhook(webhook);
    return {
      statusCode: 202,
      body: { ok: true, disposition: result.disposition }
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (error instanceof RangeError && /size limit/.test(message)) {
      return { statusCode: 413, body: { ok: false, errorCode: "payload_too_large" } };
    }
    if (/signature verification failed|signature is missing or malformed/.test(message)) {
      return { statusCode: 401, body: { ok: false, errorCode: "invalid_signature" } };
    }
    if (/delivery ID was reused/.test(message)) {
      return { statusCode: 409, body: { ok: false, errorCode: "delivery_conflict" } };
    }
    if (error instanceof TypeError || /signature is missing|delivery ID is missing|event name is required|valid JSON/.test(message)) {
      return { statusCode: 400, body: { ok: false, errorCode: "invalid_webhook_request" } };
    }
    return { statusCode: 503, body: { ok: false, errorCode: "webhook_processing_unavailable" } };
  }
}
