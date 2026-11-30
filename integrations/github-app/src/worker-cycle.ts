import type { PipelineJob } from "./orchestration.js";
import type { JobLeaseStore, LeasedPipelineJob } from "./lease-store.js";
import type { CheckRunPublisher } from "./check-run-publisher.js";

export interface WorkerRepositoryContext {
  installationId: number;
  repositoryId: number;
  currentHeadSha: string;
}

export interface WorkerExecutionResult {
  state: "success" | "failure" | "cancelled";
  /** Stable, non-sensitive identifier; never pass raw exception messages here. */
  errorCode?: string;
}

/**
 * Host-owned execution boundary. Production implementations must delegate to
 * a separately isolated executor with explicit policy/approval and resource
 * limits. This interface is not permission to execute PR code in this process.
 */
export interface TrustedExecutionAdapter {
  execute(input: {
    job: PipelineJob;
    lease: Pick<LeasedPipelineJob, "leaseOwner" | "leaseGeneration" | "attemptCount">;
    context: WorkerRepositoryContext;
    signal: AbortSignal;
  }): Promise<WorkerExecutionResult>;
}

export interface WorkerCycleInput {
  workerId: string;
  now?: () => Date;
  leaseDurationSeconds: number;
  maxAttempts: number;
  heartbeatIntervalMs?: number;
  leases: JobLeaseStore;
  publisher: CheckRunPublisher;
  execution: TrustedExecutionAdapter;
  resolveRepositoryContext(job: PipelineJob): Promise<WorkerRepositoryContext>;
}

export type WorkerCycleResult =
  | { status: "idle" }
  | { status: "lease-lost"; jobId: string }
  | { status: "completed"; jobId: string; state: "success" | "failure" | "cancelled" };

/**
 * Claims and processes at most one durable job.
 *
 * Publication and execution are gated by a current PR-head lookup. Lease
 * fencing is checked again when completing. The executor is injected and must
 * live behind a separate isolation boundary; this cycle never shells out,
 * loads repository files, or evaluates workflow-provided commands itself.
 */
export async function runOneWorkerCycle(input: WorkerCycleInput): Promise<WorkerCycleResult> {
  const now = (input.now ?? (() => new Date()))();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("worker clock returned an invalid date");
  }
  if (!input.workerId.trim()) throw new TypeError("workerId is required");
  if (!Number.isSafeInteger(input.leaseDurationSeconds) || input.leaseDurationSeconds < 5 || input.leaseDurationSeconds > 86_400) {
    throw new TypeError("leaseDurationSeconds must be between 5 and 86400");
  }
  const heartbeatIntervalMs = input.heartbeatIntervalMs ?? Math.max(1_000, Math.floor(input.leaseDurationSeconds * 1_000 / 3));
  if (!Number.isSafeInteger(heartbeatIntervalMs) || heartbeatIntervalMs < 1 ||
      heartbeatIntervalMs >= input.leaseDurationSeconds * 1_000) {
    throw new TypeError("heartbeatIntervalMs must be positive and shorter than the lease duration");
  }
  const timestamp = now.toISOString();

  const leased = await input.leases.claimNextQueuedJob({
    workerId: input.workerId,
    now: timestamp,
    leaseDurationSeconds: input.leaseDurationSeconds,
    maxAttempts: input.maxAttempts
  });
  if (!leased) return { status: "idle" };

  const context = await input.resolveRepositoryContext(leased);
  validateRepositoryContext(context);

  if (context.currentHeadSha.toLowerCase() !== leased.headSha.toLowerCase()) {
    const completed = await input.leases.completeJob({
      jobId: leased.id,
      workerId: input.workerId,
      leaseGeneration: leased.leaseGeneration,
      now: timestamp,
      state: "cancelled"
    });
    if (!completed) return { status: "lease-lost", jobId: leased.id };

    await input.publisher.publish({
      job: { ...leased, state: "cancelled", updatedAt: timestamp },
      installationId: context.installationId,
      repositoryId: context.repositoryId,
      currentHeadSha: context.currentHeadSha,
      now: timestamp,
      workerId: input.workerId,
      leaseGeneration: leased.leaseGeneration
    });
    return { status: "completed", jobId: leased.id, state: "cancelled" };
  }

  await input.publisher.publish({
    job: leased,
    installationId: context.installationId,
    repositoryId: context.repositoryId,
    currentHeadSha: context.currentHeadSha,
    now: timestamp,
    workerId: input.workerId,
    leaseGeneration: leased.leaseGeneration
  });

  const abortController = new AbortController();
  let leaseLost = false;
  let heartbeatInFlight: Promise<void> | undefined;
  const heartbeat = setInterval(() => {
    if (heartbeatInFlight || leaseLost) return;
    heartbeatInFlight = (async () => {
      try {
        const heartbeatAt = (input.now ?? (() => new Date()))();
        if (!(heartbeatAt instanceof Date) || !Number.isFinite(heartbeatAt.getTime())) {
          throw new TypeError("worker clock returned an invalid date");
        }
        const renewed = await input.leases.renewJobLease({
          jobId: leased.id,
          workerId: input.workerId,
          leaseGeneration: leased.leaseGeneration,
          now: heartbeatAt.toISOString(),
          leaseDurationSeconds: input.leaseDurationSeconds
        });
        if (!renewed) throw new Error("lease renewal rejected");
      } catch {
        leaseLost = true;
        abortController.abort();
      }
    })().finally(() => { heartbeatInFlight = undefined; });
  }, heartbeatIntervalMs);

  let result: WorkerExecutionResult;
  try {
    try {
      result = await input.execution.execute({
        job: leased,
        lease: {
          leaseOwner: leased.leaseOwner,
          leaseGeneration: leased.leaseGeneration,
          attemptCount: leased.attemptCount
        },
        context,
        signal: abortController.signal
      });
    } catch {
      // Do not persist arbitrary exception text, which may contain secrets.
      result = { state: "failure", errorCode: "executor_error" };
    }
  } finally {
    clearInterval(heartbeat);
    if (heartbeatInFlight) await heartbeatInFlight;
  }

  if (leaseLost) return { status: "lease-lost", jobId: leased.id };
  validateExecutionResult(result);
  try {
    validateExecutionResult(result);
  } catch {
    result = { state: "failure", errorCode: "executor_invalid_result" };
  }

  const finalContext = await input.resolveRepositoryContext(leased);
  validateRepositoryContext(finalContext);
  const finalState = finalContext.currentHeadSha.toLowerCase() === leased.headSha.toLowerCase()
    ? result.state
    : "cancelled";
  const completedAt = (input.now ?? (() => new Date()))();
  if (!(completedAt instanceof Date) || !Number.isFinite(completedAt.getTime())) {
    throw new TypeError("worker clock returned an invalid date");
  }
  const completedTimestamp = completedAt.toISOString();

  const saved = await input.leases.completeJob({
    jobId: leased.id,
    workerId: input.workerId,
    leaseGeneration: leased.leaseGeneration,
    now: completedTimestamp,
    state: finalState,
    ...(finalState === "failure" && result.errorCode ? { errorCode: result.errorCode } : {})
  });
  if (!saved) return { status: "lease-lost", jobId: leased.id };

  await input.publisher.publish({
    job: { ...leased, state: finalState, updatedAt: completedTimestamp },
    installationId: finalContext.installationId,
    repositoryId: finalContext.repositoryId,
    currentHeadSha: finalContext.currentHeadSha,
    now: completedTimestamp,
    workerId: input.workerId,
    leaseGeneration: leased.leaseGeneration
  });

  return { status: "completed", jobId: leased.id, state: finalState };
}

function validateRepositoryContext(context: WorkerRepositoryContext): void {
  if (!context || !Number.isSafeInteger(context.installationId) || context.installationId <= 0) {
    throw new TypeError("installationId must be a positive safe integer");
  }
  if (!Number.isSafeInteger(context.repositoryId) || context.repositoryId <= 0) {
    throw new TypeError("repositoryId must be a positive safe integer");
  }
  if (!/^[a-f0-9]{40}$/i.test(context.currentHeadSha)) {
    throw new TypeError("currentHeadSha must be a full commit SHA");
  }
}

function validateExecutionResult(result: WorkerExecutionResult): void {
  if (!result || !["success", "failure", "cancelled"].includes(result.state)) {
    throw new TypeError("executor returned an invalid terminal state");
  }
  if (result.errorCode !== undefined && !/^[a-z0-9_.-]{1,80}$/.test(result.errorCode)) {
    throw new TypeError("executor returned an invalid error code");
  }
}
