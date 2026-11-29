/**
 * Framework-neutral orchestration primitives.
 * Persistence and GitHub API calls are injected by a future adapter.
 */

export type JobState = "queued" | "running" | "success" | "failure" | "cancelled";
export type DeliveryDisposition = "accepted" | "duplicate" | "stale";

export interface DeliveryRecord {
  deliveryId: string;
  receivedAt: string;
  payloadDigest: string;
}

export interface PipelineJob {
  id: string;
  repository: string;
  pullRequestNumber: number;
  headSha: string;
  state: JobState;
  checkRunId?: number;
  installationId?: number;
  repositoryId?: number;
  createdAt: string;
  updatedAt: string;
}

export type AtomicEnqueueResult = "accepted" | "duplicate-delivery" | "duplicate-job";

export interface OrchestrationStore {
  /**
   * Must atomically persist the delivery claim and insert the job in one
   * transaction. If the job already exists, the delivery claim must still be
   * committed so a redelivery cannot repeatedly contend for the same job.
   * On storage failure, neither write may become visible.
   */
  enqueueDeliveryAndJob(record: DeliveryRecord, job: PipelineJob): Promise<AtomicEnqueueResult>;
}

export interface CreateJobInput {
  delivery: DeliveryRecord;
  repository: string;
  pullRequestNumber: number;
  headSha: string;
  now: string;
  installationId?: number;
  repositoryId?: number;
}

function requireNonBlank(value: unknown, field: string): void {
  if (typeof value !== "string" || !value.trim()) {
    throw new TypeError(`${field} is required`);
  }
}

export function validateCreateJobInput(input: CreateJobInput): void {
  if (!input || typeof input !== "object") throw new TypeError("input is required");
  requireNonBlank(input.delivery?.deliveryId, "deliveryId");
  requireNonBlank(input.delivery?.receivedAt, "receivedAt");
  requireNonBlank(input.delivery?.payloadDigest, "payloadDigest");
  requireNonBlank(input.repository, "repository");
  if (!Number.isSafeInteger(input.pullRequestNumber) || input.pullRequestNumber <= 0) {
    throw new TypeError("pullRequestNumber must be a positive safe integer");
  }
  if (typeof input.headSha !== "string" || !/^[a-f0-9]{40}$/i.test(input.headSha)) {
    throw new TypeError("headSha must be a full SHA");
  }
  requireNonBlank(input.now, "now");
  if (input.installationId !== undefined &&
      (!Number.isSafeInteger(input.installationId) || input.installationId <= 0)) {
    throw new TypeError("installationId must be a positive safe integer");
  }
  if (input.repositoryId !== undefined &&
      (!Number.isSafeInteger(input.repositoryId) || input.repositoryId <= 0)) {
    throw new TypeError("repositoryId must be a positive safe integer");
  }
}

export function makeJobId(repository: string, pullRequestNumber: number, headSha: string): string {
  return [repository.toLowerCase(), pullRequestNumber, headSha.toLowerCase()].join(":");
}

/**
 * The store owns the transaction boundary. Delivery deduplication and job
 * insertion must never be implemented as separate read/write operations.
 */
export async function enqueueJob(
  store: OrchestrationStore,
  input: CreateJobInput
): Promise<DeliveryDisposition> {
  validateCreateJobInput(input);

  const id = makeJobId(input.repository, input.pullRequestNumber, input.headSha);
  const job: PipelineJob = {
    id,
    repository: input.repository,
    pullRequestNumber: input.pullRequestNumber,
    headSha: input.headSha.toLowerCase(),
    state: "queued",
    ...(input.installationId !== undefined ? { installationId: input.installationId } : {}),
    ...(input.repositoryId !== undefined ? { repositoryId: input.repositoryId } : {}),
    createdAt: input.now,
    updatedAt: input.now
  };

  const result = await store.enqueueDeliveryAndJob(input.delivery, job);
  if (result === "accepted") return "accepted";
  if (result === "duplicate-delivery") return "duplicate";
  if (result === "duplicate-job") return "stale";
  throw new TypeError("Orchestration store returned an invalid enqueue result");
}

const transitions: Record<JobState, readonly JobState[]> = {
  queued: ["running", "cancelled"],
  running: ["success", "failure", "cancelled"],
  success: [],
  failure: [],
  cancelled: []
};

export function transitionJob(job: PipelineJob, next: JobState, now: string): PipelineJob {
  if (!transitions[job.state].includes(next)) {
    throw new Error(`Invalid job state transition: ${job.state} -> ${next}`);
  }
  return { ...job, state: next, updatedAt: now };
}

/** Ensure the orchestration layer does not apply results to a superseded PR head. */
export function isCurrentHead(job: PipelineJob, currentHeadSha: string): boolean {
  return job.headSha.toLowerCase() === currentHeadSha.toLowerCase();
}
