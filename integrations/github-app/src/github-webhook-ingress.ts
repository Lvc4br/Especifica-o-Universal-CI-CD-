import { enqueueJob, type DeliveryDisposition, type OrchestrationStore } from "./orchestration.js";
import { verifyGitHubWebhook } from "./github-webhook-signature.js";

export type GitHubWebhookIngressResult =
  | { status: "ignored"; reason: "unsupported-event" | "unsupported-action" }
  | { status: "processed"; disposition: DeliveryDisposition };

interface PullRequestWebhookPayload {
  action?: unknown;
  repository?: { full_name?: unknown };
  pull_request?: {
    number?: unknown;
    head?: { sha?: unknown };
  };
}

export interface GitHubWebhookIngressInput {
  rawBody: Uint8Array;
  signature: string | undefined;
  deliveryId: string | undefined;
  eventName: string;
  secret: string;
  store: OrchestrationStore;
  now?: () => Date;
}

/**
 * Verify, parse, validate and atomically enqueue supported PR events.
 *
 * Signature verification always runs against rawBody before JSON parsing.
 * This is a framework-neutral ingress primitive; it does not register an HTTP
 * route, publish Check Runs, dispatch runners, or execute repository content.
 */
export async function ingestGitHubWebhook(
  input: GitHubWebhookIngressInput
): Promise<GitHubWebhookIngressResult> {
  const verified = verifyGitHubWebhook({
    rawBody: input.rawBody,
    signature: input.signature,
    deliveryId: input.deliveryId,
    secret: input.secret
  });

  if (typeof input.eventName !== "string" ||
      input.eventName.length === 0 ||
      input.eventName.length > 100 ||
      input.eventName.trim() !== input.eventName ||
      /[\r\n]/.test(input.eventName)) {
    throw new TypeError("GitHub event name is missing or malformed");
  }

  if (input.eventName !== "pull_request") {
    return { status: "ignored", reason: "unsupported-event" };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(input.rawBody).toString("utf8"));
  } catch {
    throw new TypeError("GitHub webhook body must be valid JSON");
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("GitHub pull_request payload must be an object");
  }

  const prPayload = payload as PullRequestWebhookPayload;
  if (prPayload.action !== "opened" && prPayload.action !== "synchronize" && prPayload.action !== "reopened") {
    return { status: "ignored", reason: "unsupported-action" };
  }

  const repository = prPayload.repository?.full_name;
  if (typeof repository !== "string" ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) ||
      repository.includes("..")) {
    throw new TypeError("GitHub repository full_name is malformed");
  }

  const pullRequestNumber = prPayload.pull_request?.number;
  if (typeof pullRequestNumber !== "number" ||
      !Number.isSafeInteger(pullRequestNumber) || pullRequestNumber <= 0) {
    throw new TypeError("GitHub pull request number is invalid");
  }

  const headSha = prPayload.pull_request?.head?.sha;
  if (typeof headSha !== "string" || !/^[a-f0-9]{40}$/i.test(headSha)) {
    throw new TypeError("GitHub pull request head SHA is invalid");
  }

  const now = (input.now ?? (() => new Date()))();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("Ingress clock returned an invalid date");
  }
  const timestamp = now.toISOString();

  const disposition = await enqueueJob(input.store, {
    delivery: {
      deliveryId: verified.deliveryId,
      receivedAt: timestamp,
      payloadDigest: verified.bodySha256
    },
    repository: repository.toLowerCase(),
    pullRequestNumber,
    headSha,
    now: timestamp
  });

  return { status: "processed", disposition };
}
