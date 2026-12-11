import { TextDecoder } from "node:util";
import type { WorkerCredentialProvider, WorkerAuthenticationInput, VerifiedWorkerRequest } from "./worker-authentication.js";
import { WorkerAuthenticationError } from "./worker-authentication.js";
import { verifyWorkerRequest } from "./worker-authentication.js";
import type { JobLeaseStore } from "./lease-store.js";
import { validateTrustedQualityGateArtifact } from "./quality-gate-artifact.js";
import type { TrustedQualityGateArtifact } from "./quality-gate-artifact.js";

export const WORKER_ARTIFACT_INGRESS_PATH = "/api/v1/worker/artifacts";

export type WorkerArtifactIngressStatus =
  | "accepted"
  | "duplicate"
  | "stale"
  | "replay"
  | "superseded";

export class WorkerArtifactAuthenticationError extends Error {
  constructor() {
    super("Worker authentication failed");
    this.name = "WorkerArtifactAuthenticationError";
  }
}

export class WorkerArtifactIngressError extends Error {
  constructor(
    readonly code: "invalid_route" | "invalid_payload" | "invalid_artifact",
    message: string
  ) {
    super(message);
    this.name = "WorkerArtifactIngressError";
  }
}

export interface WorkerCurrentHeadResolver {
  getCurrentHeadSha(input: {
    repository: string;
    pullRequestNumber: number;
  }): Promise<string | undefined>;
}

export interface WorkerArtifactIngressOptions {
  credentials: WorkerCredentialProvider;
  leases: Pick<JobLeaseStore, "getActiveLease" | "persistQualityGateArtifactAndCompleteWithNonce">;
  currentHead: WorkerCurrentHeadResolver;
  now?: () => number;
  maxClockSkewSeconds?: number;
  maxBodyBytes?: number;
}

interface WorkerArtifactEnvelope {
  schemaVersion: "1.0";
  jobId: string;
  leaseGeneration: number;
  terminalState: "success" | "failure";
  artifact: TrustedQualityGateArtifact;
}

/**
 * Framework-neutral trusted artifact ingress.
 *
 * HMAC verification is performed against exact raw bytes before JSON parsing.
 * Artifact schema/provenance and the current PR head are checked before the
 * final PostgreSQL transaction. That transaction remains authoritative for
 * nonce replay, lease fencing, artifact persistence and terminal completion.
 */
export async function acceptWorkerQualityGateArtifact(
  request: WorkerAuthenticationInput,
  options: WorkerArtifactIngressOptions
): Promise<WorkerArtifactIngressStatus> {
  if (!options || !options.credentials || !options.leases || !options.currentHead) {
    throw new TypeError("Worker ingress credentials, lease store and current-head resolver are required");
  }
  if (request?.method !== "POST" || request?.path !== WORKER_ARTIFACT_INGRESS_PATH) {
    throw new WorkerArtifactIngressError("invalid_route", "Worker artifact ingress requires the canonical POST route");
  }

  const receivedAtMs = (options.now ?? Date.now)();
  let verified: VerifiedWorkerRequest;
  try {
    verified = await verifyWorkerRequest(request, {
      credentials: options.credentials,
      now: () => receivedAtMs,
      maxClockSkewSeconds: options.maxClockSkewSeconds,
      maxBodyBytes: options.maxBodyBytes
    });
  } catch (error) {
    if (error instanceof RangeError) throw error;
    if (error instanceof WorkerAuthenticationError) throw new WorkerArtifactAuthenticationError();
    if (error instanceof TypeError) {
      throw new WorkerArtifactIngressError("invalid_payload", "Worker authentication headers are malformed");
    }
    throw error;
  }

  let decoded: string;
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(request.rawBody);
  } catch {
    throw new WorkerArtifactIngressError("invalid_payload", "Worker request body must be valid UTF-8");
  }

  let value: unknown;
  try {
    value = JSON.parse(decoded);
  } catch {
    throw new WorkerArtifactIngressError("invalid_payload", "Worker request body must contain valid JSON");
  }
  const envelope = parseEnvelope(value);
  const now = new Date(receivedAtMs).toISOString();

  const job = await options.leases.getActiveLease({
    jobId: envelope.jobId,
    workerId: verified.workerId,
    leaseGeneration: envelope.leaseGeneration,
    now
  });
  if (!job) return "stale";

  const validation = validateTrustedQualityGateArtifact(envelope.artifact, {
    job,
    terminalState: envelope.terminalState
  });
  if (!validation.valid || !validation.artifact) {
    throw new WorkerArtifactIngressError(
      "invalid_artifact",
      "Trusted Quality Gate artifact failed validation: " + validation.issues.join("; ")
    );
  }

  const currentHeadSha = await options.currentHead.getCurrentHeadSha({
    repository: job.repository,
    pullRequestNumber: job.pullRequestNumber
  });
  if (typeof currentHeadSha !== "string" ||
      currentHeadSha.toLowerCase() !== job.headSha.toLowerCase()) {
    return "superseded";
  }

  return options.leases.persistQualityGateArtifactAndCompleteWithNonce({
    jobId: job.id,
    workerId: verified.workerId,
    leaseGeneration: job.leaseGeneration,
    now,
    state: envelope.terminalState,
    nonce: verified.nonce,
    nonceExpiresAt: verified.nonceExpiresAt,
    artifact: validation.artifact
  });
}

function parseEnvelope(value: unknown): WorkerArtifactEnvelope {
  if (!isRecord(value)) {
    throw new WorkerArtifactIngressError("invalid_payload", "Worker artifact envelope must be an object");
  }
  const allowed = ["schemaVersion", "jobId", "leaseGeneration", "terminalState", "artifact"];
  if (Object.keys(value).some(key => !allowed.includes(key)) ||
      value.schemaVersion !== "1.0" ||
      typeof value.jobId !== "string" ||
      value.jobId.length < 1 || value.jobId.length > 512 ||
      value.jobId.trim() !== value.jobId ||
      !Number.isSafeInteger(value.leaseGeneration) ||
      Number(value.leaseGeneration) < 1 ||
      (value.terminalState !== "success" && value.terminalState !== "failure") ||
      !Object.prototype.hasOwnProperty.call(value, "artifact")) {
    throw new WorkerArtifactIngressError("invalid_payload", "Worker artifact envelope fields are malformed");
  }
  return value as unknown as WorkerArtifactEnvelope;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
