import { verifyGitHubWebhook } from "./github-webhook-signature.js";
import {
  enqueueJob,
  type OrchestrationStore
} from "./orchestration.js";

const MAX_WEBHOOK_BODY_BYTES = 1_000_000;
const SUPPORTED_PULL_REQUEST_ACTIONS = new Set([
  "opened",
  "synchronize",
  "reopened",
  "ready_for_review"
]);

export interface GitHubPullRequestWebhookPayload {
  action?: unknown;
  installation?: { id?: unknown };
  repository?: { id?: unknown; full_name?: unknown };
  pull_request?: {
    number?: unknown;
    draft?: unknown;
    merged?: unknown;
    state?: unknown;
    head?: { sha?: unknown };
  };
}

export interface GitHubWebhookIngestionInput {
  rawBody: Uint8Array;
  signature: string | undefined;
  deliveryId: string | undefined;
  eventName: string | undefined;
  secret: string;
  store: OrchestrationStore;
  authorizeInstallation(input: {
    installationId: number;
    repositoryId: number;
    repositoryFullName: string;
  }): Promise<boolean>;
  now?: () => Date;
}

export type GitHubWebhookIngestionResult =
  | { status: "accepted" }
  | { status: "duplicate" }
  | { status: "stale" }
  | { status: "ignored"; reason: "unsupported-event" | "unsupported-action" | "draft-pull-request" | "closed-pull-request" }
  | { status: "unauthorized" };

/**
 * Verify a GitHub webhook and atomically enqueue an eligible pull request.
 * This is a framework-neutral service; it does not register an HTTP listener,
 * attach to Probot, publish Check Runs, or execute repository code.
 */
export async function ingestGitHubPullRequestWebhook(
  input: GitHubWebhookIngestionInput
): Promise<GitHubWebhookIngestionResult> {
  if (!(input.rawBody instanceof Uint8Array) ||
      input.rawBody.byteLength === 0 ||
      input.rawBody.byteLength > MAX_WEBHOOK_BODY_BYTES) {
    throw new TypeError("GitHub webhook body must be between 1 byte and 1 MB");
  }

  const verified = verifyGitHubWebhook({
    rawBody: input.rawBody,
    signature: input.signature,
    deliveryId: input.deliveryId,
    secret: input.secret
  });

  if (input.eventName !== "pull_request") {
    return { status: "ignored", reason: "unsupported-event" };
  }

  let payload: GitHubPullRequestWebhookPayload;
  try {
    payload = JSON.parse(Buffer.from(input.rawBody).toString("utf8")) as GitHubPullRequestWebhookPayload;
  } catch {
    throw new TypeError("Signed GitHub webhook body is not valid JSON");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new TypeError("GitHub webhook payload must be an object");
  }

  if (typeof payload.action !== "string" ||
      !SUPPORTED_PULL_REQUEST_ACTIONS.has(payload.action)) {
    return { status: "ignored", reason: "unsupported-action" };
  }

  const installationId = positiveSafeInteger(payload.installation?.id, "installation.id");
  const repositoryId = positiveSafeInteger(payload.repository?.id, "repository.id");
  const pullRequestNumber = positiveSafeInteger(payload.pull_request?.number, "pull_request.number");
  const repositoryFullName = requireRepositoryFullName(payload.repository?.full_name);
  const headSha = requireFullSha(payload.pull_request?.head?.sha);

  if (typeof payload.pull_request?.draft !== "boolean" ||
      typeof payload.pull_request?.merged !== "boolean" ||
      typeof payload.pull_request?.state !== "string") {
    throw new TypeError("GitHub webhook pull_request state fields are malformed");
  }
  if (payload.pull_request.draft) {
    return { status: "ignored", reason: "draft-pull-request" };
  }
  if (payload.pull_request.merged || payload.pull_request.state !== "open") {
    return { status: "ignored", reason: "closed-pull-request" };
  }

  if (typeof input.authorizeInstallation !== "function") {
    throw new TypeError("Installation authorization callback is required");
  }
  let authorized = false;
  try {
    authorized = await input.authorizeInstallation({
      installationId,
      repositoryId,
      repositoryFullName
    });
  } catch {
    return { status: "unauthorized" };
  }
  if (!authorized) return { status: "unauthorized" };

  const now = (input.now ?? (() => new Date()))();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("Webhook ingestion clock returned an invalid date");
  }
  const disposition = await enqueueJob(input.store, {
    delivery: {
      deliveryId: verified.deliveryId,
      receivedAt: now.toISOString(),
      payloadDigest: verified.bodySha256
    },
    repository: repositoryFullName,
    pullRequestNumber,
    headSha,
    now: now.toISOString()
  });

  if (disposition === "accepted") return { status: "accepted" };
  if (disposition === "duplicate") return { status: "duplicate" };
  if (disposition === "stale") return { status: "stale" };
  throw new TypeError("Orchestration layer returned an invalid webhook disposition");
}

function positiveSafeInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(`GitHub webhook ${field} must be a positive safe integer`);
  }
  return value;
}

function requireRepositoryFullName(value: unknown): string {
  if (typeof value !== "string" || value.length > 255 ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) {
    throw new TypeError("GitHub webhook repository.full_name is invalid");
  }
  return value;
}

function requireFullSha(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{40}$/i.test(value)) {
    throw new TypeError("GitHub webhook pull_request.head.sha must be a full commit SHA");
  }
  return value.toLowerCase();
}
