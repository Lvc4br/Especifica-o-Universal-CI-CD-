import { createHash } from "node:crypto";
import type { Probot } from "probot";
import { enqueueJob, type DeliveryDisposition, type OrchestrationStore } from "./orchestration.js";

interface PullRequestWebhookPayload {
  action: "opened" | "synchronize";
  installation: { id: number };
  repository: { id: number; full_name: string };
  pull_request: {
    number: number;
    head: { sha: string };
  };
}
export interface GitHubAppIngestionDependencies {
  store: OrchestrationStore;
  now?: () => string;
}
const MAX_SERIALIZED_PAYLOAD_BYTES = 1_000_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function requirePositiveId(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError(field + " must be a positive safe integer");
  }
  return Number(value);
}
function parsePullRequestPayload(value: unknown): PullRequestWebhookPayload {
  if (!isRecord(value)) throw new TypeError("GitHub webhook payload must be an object.");
  if (value.action !== "opened" && value.action !== "synchronize") {
    throw new TypeError("Unsupported pull_request action.");
  }
  if (!isRecord(value.installation) || !isRecord(value.repository) ||
      !isRecord(value.pull_request) || !isRecord(value.pull_request.head)) {
    throw new TypeError("GitHub pull_request payload is missing required objects.");
  }
  const installationId = requirePositiveId(value.installation.id, "installation.id");
  const repositoryId = requirePositiveId(value.repository.id, "repository.id");
  const repository = value.repository.full_name;
  if (typeof repository !== "string" || !/^[^/\s]+\/[^/\s]+$/.test(repository)) {
    throw new TypeError("repository.full_name must use owner/repository format.");
  }
  const pullRequestNumber = requirePositiveId(value.pull_request.number, "pull_request.number");
  const headSha = value.pull_request.head.sha;
  if (typeof headSha !== "string" || !/^[a-f0-9]{40}$/i.test(headSha)) {
    throw new TypeError("pull_request.head.sha must be a full SHA.");
  }
  return {
    action: value.action,
    installation: { id: installationId },
    repository: { id: repositoryId, full_name: repository },
    pull_request: { number: pullRequestNumber, head: { sha: headSha.toLowerCase() } }
  };
}

/**
 * Converts a verified Probot pull_request event into an atomic delivery/job
 * enqueue. The complete payload is hashed, but never persisted or logged.
 */
export async function ingestPullRequestWebhook(
  store: OrchestrationStore,
  payload: unknown,
  now = new Date().toISOString()
): Promise<DeliveryDisposition> {
  const parsed = parsePullRequestPayload(payload);
  if (typeof now !== "string" || !Number.isFinite(Date.parse(now))) {
    throw new TypeError("now must be a valid timestamp.");
  }
  const serialized = JSON.stringify(payload);
  if (typeof serialized !== "string") throw new TypeError("GitHub webhook payload is not serializable.");
  if (Buffer.byteLength(serialized, "utf8") > MAX_SERIALIZED_PAYLOAD_BYTES) {
    throw new RangeError("GitHub webhook payload exceeds the ingestion size limit.");
  }
  const payloadDigest = createHash("sha256").update(serialized, "utf8").digest("hex");
  const deliveryId = "github-pull-request:" + createHash("sha256")
    .update(parsed.action + ":" + payloadDigest, "utf8")
    .digest("hex");

  return enqueueJob(store, {
    delivery: {
      deliveryId,
      receivedAt: now,
      payloadDigest: "sha256:" + payloadDigest
    },
    repository: parsed.repository.full_name,
    pullRequestNumber: parsed.pull_request.number,
    headSha: parsed.pull_request.head.sha,
    installationId: parsed.installation.id,
    repositoryId: parsed.repository.id,
    now
  });
}

/**
 * Creates a Probot plugin that queues only opened/synchronize events.
 * Probot validates webhook signatures before these handlers execute.
 */
export function createGitHubAppIngestionPlugin(
  dependencies: GitHubAppIngestionDependencies
): (app: Probot) => void {
  const now = dependencies.now ?? (() => new Date().toISOString());
  return (app: Probot): void => {
    const handle = async (context: Parameters<Parameters<Probot["on"]>[1]>[0]): Promise<void> => {
      const disposition = await ingestPullRequestWebhook(
        dependencies.store,
        context.payload,
        now()
      );
      context.log.info({
        disposition,
        repository: context.payload.repository.full_name,
        pullRequest: context.payload.pull_request.number,
        headSha: context.payload.pull_request.head.sha
      }, "Universal CI/CD queued pull request metadata");
    };
    app.on("pull_request.opened", handle);
    app.on("pull_request.synchronize", handle);
  };
}
