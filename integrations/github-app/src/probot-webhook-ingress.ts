import { createHash } from "node:crypto";
import { enqueueJob, type DeliveryDisposition, type OrchestrationStore } from "./orchestration.js";

export type ProbotIngressResult =
  | { status: "ignored"; reason: "unsupported-event" | "unsupported-action" }
  | { status: "processed"; disposition: DeliveryDisposition };

interface ProbotPullRequestPayload {
  action?: unknown;
  repository?: { full_name?: unknown };
  pull_request?: {
    number?: unknown;
    head?: { sha?: unknown };
  };
}

export interface ProbotVerifiedWebhook {
  /** Probot's webhook delivery identifier; supplied after its signature middleware. */
  deliveryId: string;
  /** Probot event name, for example pull_request. */
  eventName: string;
  /** Parsed JSON payload from Probot's verified webhook request. */
  payload: unknown;
}

export interface ProbotIngressOptions {
  store: OrchestrationStore;
  now?: () => Date;
}

/**
 * Ingest an event only after Probot has accepted its webhook signature.
 *
 * Unlike the raw HTTP ingress helper, this adapter receives Probot's parsed
 * payload and delivery metadata. Probot owns HMAC verification; this adapter
 * hashes the parsed payload for delivery-ID reuse detection and atomically
 * enqueues supported PR heads. Never call it with arbitrary client input.
 */
export async function ingestProbotVerifiedWebhook(
  webhook: ProbotVerifiedWebhook,
  options: ProbotIngressOptions
): Promise<ProbotIngressResult> {
  if (!webhook || typeof webhook !== "object") {
    throw new TypeError("verified Probot webhook is required");
  }
  if (typeof webhook.deliveryId !== "string" ||
      webhook.deliveryId.length === 0 ||
      webhook.deliveryId.length > 256 ||
      webhook.deliveryId.trim() !== webhook.deliveryId ||
      /[\r\n]/.test(webhook.deliveryId)) {
    throw new TypeError("Probot delivery ID is missing or malformed");
  }
  if (typeof webhook.eventName !== "string" ||
      webhook.eventName.length === 0 ||
      webhook.eventName.length > 100 ||
      webhook.eventName.trim() !== webhook.eventName ||
      /[\r\n]/.test(webhook.eventName)) {
    throw new TypeError("Probot event name is missing or malformed");
  }

  if (webhook.eventName !== "pull_request") {
    return { status: "ignored", reason: "unsupported-event" };
  }
  if (!webhook.payload || typeof webhook.payload !== "object" ||
      Array.isArray(webhook.payload)) {
    throw new TypeError("Probot pull_request payload must be an object");
  }

  const payload = webhook.payload as ProbotPullRequestPayload;
  if (payload.action !== "opened" && payload.action !== "synchronize" && payload.action !== "reopened") {
    return { status: "ignored", reason: "unsupported-action" };
  }

  const repository = payload.repository?.full_name;
  if (typeof repository !== "string" ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) ||
      repository.includes("..")) {
    throw new TypeError("Probot repository full_name is malformed");
  }

  const pullRequestNumber = payload.pull_request?.number;
  if (typeof pullRequestNumber !== "number" ||
      !Number.isSafeInteger(pullRequestNumber) || pullRequestNumber <= 0) {
    throw new TypeError("Probot pull request number is invalid");
  }

  const headSha = payload.pull_request?.head?.sha;
  if (typeof headSha !== "string" || !/^[a-f0-9]{40}$/i.test(headSha)) {
    throw new TypeError("Probot pull request head SHA is invalid");
  }

  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(webhook.payload);
  } catch {
    throw new TypeError("Probot webhook payload is not serializable");
  }
  if (typeof serialized !== "string") {
    throw new TypeError("Probot webhook payload is not serializable");
  }

  const now = (options.now ?? (() => new Date()))();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("Probot ingress clock returned an invalid date");
  }
  const timestamp = now.toISOString();
  const payloadDigest = createHash("sha256").update(serialized).digest("hex");

  const disposition = await enqueueJob(options.store, {
    delivery: {
      deliveryId: webhook.deliveryId,
      receivedAt: timestamp,
      payloadDigest
    },
    repository: repository.toLowerCase(),
    pullRequestNumber,
    headSha,
    now: timestamp
  });

  return { status: "processed", disposition };
}
