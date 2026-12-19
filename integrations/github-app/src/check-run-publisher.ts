import type { PipelineJob } from "./orchestration.js";
import type { CheckRunAnnotation } from "./check-run-lifecycle.js";
import {
  buildCheckRunLifecyclePayload,
  isCheckRunTerminal,
  type CheckRunLifecyclePayload
} from "./check-run-lifecycle.js";
import {
  buildPendingCheckRunPayload,
  type PendingCheckRunPayload
} from "./check-runs.js";

export interface RemoteCheckRun extends CheckRunLifecyclePayload {
  id: number;
  name: string;
  head_sha: string;
  external_id: string;
}

export interface CheckRunTransport {
  /**
   * Must paginate until all Check Runs for the ref have been inspected.
   * The publisher uses external_id to recover after a remote create succeeds
   * but the local persistence step fails.
   */
  findByExternalId(input: {
    repository: string;
    headSha: string;
    name: string;
    externalId: string;
  }): Promise<RemoteCheckRun | undefined>;
  create(input: {
    repository: string;
    payload: PendingCheckRunPayload;
  }): Promise<RemoteCheckRun>;
  getById(input: { repository: string; checkRunId: number }): Promise<RemoteCheckRun>;
  update(input: {
    repository: string;
    checkRunId: number;
    payload: CheckRunLifecyclePayload;
  }): Promise<RemoteCheckRun>;
}

export interface CheckRunPublicationStore {
  /** Serialize publication for one repository + PR + head SHA key. */
  withPublicationLock<T>(key: string, work: () => Promise<T>): Promise<T>;
  getCheckRunId(jobId: string): Promise<number | undefined>;
  saveCheckRunId(jobId: string, checkRunId: number): Promise<void>;
}

export interface CheckRunPublicationAuthorizer {
  /**
   * Must verify current durable ownership for running/terminal updates.
   * Queued publication must be authorized by the caller's trusted webhook path.
   */
  canPublish(input: {
    job: PipelineJob;
    intent: "queued" | "running" | "terminal";
    workerId?: string;
    leaseGeneration?: number;
    terminalReason?: "lease_expired" | "job_cancelled";
    now: string;
  }): Promise<boolean>;
}

export interface PublishCheckRunInput {
  job: PipelineJob;
  installationId: number;
  repositoryId: number;
  currentHeadSha: string;
  now: string;
  workerId?: string;
  leaseGeneration?: number;
  /** Final Quality Gate output produced from trusted, validated run artifacts. */
  qualityGate?: {
    passed: boolean;
    output: CheckRunLifecyclePayload["output"];
  };
  /** Operational terminal state written by the trusted dispatcher, without a Quality Gate artifact. */
  terminalReason?: "lease_expired" | "job_cancelled";
}

/**
 * Coordinates remote Check Run creation/update with durable ID recovery.
 * It never obtains credentials or constructs an HTTP client; callers inject
 * a least-privilege transport. No webhook or worker is wired to this class.
 */
export class CheckRunPublisher {
  constructor(
    private readonly transport: CheckRunTransport,
    private readonly store: CheckRunPublicationStore,
    private readonly authorizer: CheckRunPublicationAuthorizer
  ) {}

  async publish(input: PublishCheckRunInput): Promise<RemoteCheckRun> {
    const { job } = input;
    const lifecycle = buildCheckRunLifecyclePayload({
      job,
      currentHeadSha: input.currentHeadSha,
      now: input.now
    });
    if (input.terminalReason !== undefined &&
        (!((input.terminalReason === "lease_expired" && job.state === "failure") || (input.terminalReason === "job_cancelled" && job.state === "cancelled")) || input.qualityGate !== undefined)) {
      throw new Error("Operational terminal reason must match a failed job without Quality Gate output");
    }
    if (input.qualityGate) {
      const expectedConclusion = input.qualityGate.passed ? "success" : "failure";
      if (lifecycle.status !== "completed" ||
          lifecycle.conclusion !== expectedConclusion ||
          (job.state !== "success" && job.state !== "failure") ||
          input.qualityGate.passed !== (job.state === "success")) {
        throw new Error("Quality Gate output must match the current terminal job result");
      }
      validateQualityGateOutput(input.qualityGate.output);
      lifecycle.output = input.qualityGate.output;
    }
    const intent = lifecycle.status === "queued"
      ? "queued"
      : lifecycle.status === "in_progress"
        ? "running"
        : "terminal";

    const key = [job.repository.toLowerCase(), job.pullRequestNumber, job.headSha.toLowerCase()].join(":");
    return this.store.withPublicationLock(key, async () => {
      // Re-check durable lease/authorization after acquiring the cross-process lock.
      const authorized = await this.authorizer.canPublish({
        job,
        intent,
        ...(input.workerId ? { workerId: input.workerId } : {}),
        ...(input.leaseGeneration !== undefined
          ? { leaseGeneration: input.leaseGeneration }
          : {}),
        ...(input.terminalReason ? { terminalReason: input.terminalReason } : {}),
        now: input.now
      });
      if (!authorized) throw new Error("Check Run publication is not authorized");
      const correlation = buildPendingCheckRunPayload({
        headSha: job.headSha,
        installationId: input.installationId,
        repositoryId: input.repositoryId,
        pullRequestNumber: job.pullRequestNumber
      });

      let checkRunId = await this.store.getCheckRunId(job.id);
      if (checkRunId === undefined) {
        const recovered = await this.transport.findByExternalId({
          repository: job.repository,
          headSha: job.headSha,
          name: correlation.name,
          externalId: correlation.external_id
        });
        if (recovered) {
          assertCorrelatedCheckRun(recovered, correlation.head_sha, correlation.external_id);
          checkRunId = recovered.id;
          await this.store.saveCheckRunId(job.id, checkRunId);
        }
      }

      if (checkRunId === undefined) {
        const created = await this.transport.create({
          repository: job.repository,
          payload: correlation
        });
        if (!Number.isSafeInteger(created.id) || created.id <= 0) {
          throw new TypeError("GitHub returned an invalid Check Run ID");
        }
        assertCorrelatedCheckRun(created, correlation.head_sha, correlation.external_id);
        checkRunId = created.id;
        // If this write fails, the next attempt reconciles by external_id.
        await this.store.saveCheckRunId(job.id, checkRunId);
      }

      const current = await this.transport.getById({ repository: job.repository, checkRunId });
      assertCorrelatedCheckRun(current, correlation.head_sha, correlation.external_id);
      if (isCheckRunTerminal(current.status)) {
        if (lifecycle.status !== "completed" || current.conclusion !== lifecycle.conclusion) {
          throw new Error("Refusing to modify an already completed Check Run");
        }
        assertPublishedOutput(current, lifecycle);
        return current;
      }

      const updated = await this.transport.update({
        repository: job.repository,
        checkRunId,
        payload: lifecycle
      });
      // Treat the remote response as untrusted: never report publication success
      // unless GitHub returned the same run and lifecycle we requested.
      assertCorrelatedCheckRun(updated, correlation.head_sha, correlation.external_id);
      assertPublishedLifecycle(updated, lifecycle);
      return updated;
    });
  }
}

function assertCorrelatedCheckRun(
  checkRun: RemoteCheckRun,
  expectedHeadSha: string,
  expectedExternalId: string
): void {
  if (!Number.isSafeInteger(checkRun.id) || checkRun.id <= 0) {
    throw new TypeError("GitHub returned an invalid Check Run ID");
  }
  if (
    checkRun.head_sha.toLowerCase() !== expectedHeadSha.toLowerCase() ||
    checkRun.external_id !== expectedExternalId ||
    checkRun.name !== "Universal CI/CD"
  ) {
    throw new Error("Remote Check Run correlation does not match this job");
  }
}

function assertPublishedLifecycle(
  actual: RemoteCheckRun,
  expected: CheckRunLifecyclePayload
): void {
  if (actual.status !== expected.status ||
      (expected.status === "completed" && actual.conclusion !== expected.conclusion)) {
    throw new Error("GitHub Check Run update response does not match the requested lifecycle");
  }
  assertPublishedOutput(actual, expected);
}

/** Verify the visible summary as well as status so retries cannot accept stale terminal content. */
function assertPublishedOutput(
  actual: RemoteCheckRun,
  expected: CheckRunLifecyclePayload
): void {
  const actualAnnotations = normalizeAnnotations(actual.output.annotations ?? []);
  const expectedAnnotations = normalizeAnnotations(expected.output.annotations ?? []);
  if (actual.output.title !== expected.output.title ||
      actual.output.summary !== expected.output.summary ||
      JSON.stringify(actualAnnotations) !== JSON.stringify(expectedAnnotations)) {
    throw new Error("GitHub Check Run output does not match the requested publication");
  }
}

function normalizeAnnotations(annotations: CheckRunAnnotation[]): CheckRunAnnotation[] {
  return annotations.map(annotation => ({
    path: annotation.path,
    start_line: annotation.start_line,
    end_line: annotation.end_line,
    ...(annotation.start_column === undefined ? {} : { start_column: annotation.start_column }),
    ...(annotation.end_column === undefined ? {} : { end_column: annotation.end_column }),
    annotation_level: annotation.annotation_level,
    title: annotation.title,
    message: annotation.message
  }));
}

function validateQualityGateOutput(output: CheckRunLifecyclePayload["output"]): void {
  if (!output || typeof output !== "object" ||
      typeof output.title !== "string" || output.title.length < 1 || output.title.length > 255 ||
      typeof output.summary !== "string" || output.summary.length < 1 || output.summary.length > 65_535 ||
      (output.annotations !== undefined &&
        (!Array.isArray(output.annotations) || output.annotations.length > 50))) {
    throw new TypeError("Quality Gate Check Run output is malformed or exceeds GitHub limits");
  }
  for (const annotation of output.annotations ?? []) {
    const hasStartColumn = annotation?.start_column !== undefined;
    const hasEndColumn = annotation?.end_column !== undefined;
    if (!annotation || typeof annotation.path !== "string" ||
        !isSafeAnnotationPath(annotation.path) ||
        !Number.isSafeInteger(annotation.start_line) || annotation.start_line < 1 ||
        !Number.isSafeInteger(annotation.end_line) || annotation.end_line < annotation.start_line ||
        (hasStartColumn !== hasEndColumn) ||
        (hasStartColumn && (!Number.isSafeInteger(annotation.start_column) || annotation.start_column! < 1 ||
          !Number.isSafeInteger(annotation.end_column) || annotation.end_column! < annotation.start_column!)) ||
        !["notice", "warning", "failure"].includes(annotation.annotation_level) ||
        typeof annotation.title !== "string" || annotation.title.length > 255 ||
        typeof annotation.message !== "string" || annotation.message.length > 65_535) {
      throw new TypeError("Quality Gate Check Run annotation is malformed");
    }
  }
}

function isSafeAnnotationPath(value: string): boolean {
  return value.length <= 1024 && !value.startsWith("/") && !value.includes("\\") &&
    !/^[A-Za-z]:/.test(value) &&
    value.split("/").every(segment => segment.length > 0 && segment !== "." && segment !== ".." &&
      !/[\u0000-\u001f\u007f:]/.test(segment));
}
