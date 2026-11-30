import { enqueueJob, type OrchestrationStore } from "./orchestration.js";
import { verifyGitHubWebhook } from "./github-webhook-signature.js";

export type WebhookIntakeResult =
  | { disposition: "accepted" | "duplicate" | "stale"; deliveryId: string }
  | { disposition: "ignored"; deliveryId: string; reason: "unsupported-event" | "unsupported-action" };

export interface GitHubWebhookIntakeOptions {
  rawBody: Uint8Array;
  signature: string | undefined;
  deliveryId: string | undefined;
  eventName: string | undefined;
  secret: string;
  store: OrchestrationStore;
  now?: () => Date;
  maxBodyBytes?: number;
}

interface PullRequestWebhookPayload {
  action?: unknown;
  installation?: { id?: unknown };
  repository?: { id?: unknown; full_name?: unknown };
  pull_request?: {
    number?: unknown;
    head?: { sha?: unknown };
  };
}

/**
 * Verify and durably enqueue supported pull_request events.
 *
 * This is a framework-neutral handler: it does not expose an HTTP endpoint,
 * call GitHub APIs, mint tokens, publish Check Runs, or execute repository code.
 */
export async function ingestGitHubWebhook(
  options: GitHubWebhookIntakeOptions
): Promise<WebhookIntakeResult> {
  const maxBodyBytes = options.maxBodyBytes ?? 1_048_576;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes <= 0) {
    throw new TypeError("maxBodyBytes must be a positive safe integer");
  }
  if (options.rawBody.byteLength > maxBodyBytes) {
    throw new RangeError("GitHub webhook body exceeds the configured size limit");
  }

  const verified = verifyGitHubWebhook({
    rawBody: options.rawBody,
    signature: options.signature,
    deliveryId: options.deliveryId,
    secret: options.secret
  });

  if (typeof options.eventName !== "string" || !options.eventName.trim()) {
    throw new TypeError("GitHub event name is required");
  }
  if (options.eventName !== "pull_request") {
    return {
      disposition: "ignored",
      deliveryId: verified.deliveryId,
      reason: "unsupported-event"
    };
  }

  let payload: PullRequestWebhookPayload;
  try {
    payload = JSON.parse(Buffer.from(options.rawBody).toString("utf8")) as PullRequestWebhookPayload;
  } catch {
    throw new TypeError("GitHub webhook body must be valid JSON");
  }

  if (payload.action !== "opened" && payload.action !== "synchronize") {
    return {
      disposition: "ignored",
      deliveryId: verified.deliveryId,
      reason: "unsupported-action"
    };
  }

  const installationId = payload.installation?.id;
  const repositoryId = payload.repository?.id;
  const repository = payload.repository?.full_name;
  const pullRequestNumber = payload.pull_request?.number;
  const headSha = payload.pull_request?.head?.sha;
  if (typeof installationId !== "number" || !Number.isSafeInteger(installationId) || installationId <= 0) {
    throw new TypeError("Webhook installation ID is invalid");
  }
  if (typeof repositoryId !== "number" || !Number.isSafeInteger(repositoryId) || repositoryId <= 0) {
    throw new TypeError("Webhook repository ID is invalid");
  }
  if (typeof repository !== "string") {
    throw new TypeError("Webhook repository full_name is invalid");
  }
  const repositoryParts = repository.split("/");
  if (repositoryParts.length !== 2 ||
      repositoryParts.some(part => !/^[A-Za-z0-9_.-]+$/.test(part) || part === "." || part === "..")) {
    throw new TypeError("Webhook repository full_name is invalid");
  }
  if (typeof pullRequestNumber !== "number" ||
      !Number.isSafeInteger(pullRequestNumber) || pullRequestNumber <= 0) {
    throw new TypeError("Webhook pull request number is invalid");
  }
  if (typeof headSha !== "string" || !/^[a-f0-9]{40}$/i.test(headSha)) {
    throw new TypeError("Webhook pull request head SHA is invalid");
  }

  const now = (options.now ?? (() => new Date()))();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("Webhook intake clock returned an invalid date");
  }
  const timestamp = now.toISOString();
  const disposition = await enqueueJob(options.store, {
    delivery: {
      deliveryId: verified.deliveryId,
      receivedAt: timestamp,
      payloadDigest: verified.bodySha256
    },
    installationId,
    repositoryId,
    repository,
    pullRequestNumber,
    headSha,
    now: timestamp
  });

  return { disposition, deliveryId: verified.deliveryId };
}
