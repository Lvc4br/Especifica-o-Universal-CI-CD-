import type { PipelineJob } from "./orchestration.js";
import type { LeasedPipelineJob, JobLeaseStore } from "./lease-store.js";
import type { InstallationScopedCheckRunPublisher } from "./installation-scoped-check-run-publisher.js";

export interface WorkerRepositoryContext {
  installationId: number;
  repositoryId: number;
  currentHeadSha: string;
}

export interface WorkerRepositoryContextResolver {
  resolve(job: PipelineJob): Promise<WorkerRepositoryContext>;
}

export interface IsolatedExecutionProviderCapabilities {
  isolation: "container" | "virtual-machine";
  network: "disabled";
  secrets: "none";
  workspace: "ephemeral-copy";
}

export interface WorkerExecutionOutcome {
  state: "success" | "failure" | "cancelled";
  errorCode?: string;
}

export interface IsolatedExecutionProvider {
  readonly capabilities: IsolatedExecutionProviderCapabilities;
  execute(input: {
    job: LeasedPipelineJob;
    repository: WorkerRepositoryContext;
    signal: AbortSignal;
  }): Promise<WorkerExecutionOutcome>;
}

export interface WorkerCheckRunPublisherFactory {
  create(installationId: number): InstallationScopedCheckRunPublisher;
}

export interface GitHubAppJobWorkerOptions {
  workerId: string;
  leaseStore: JobLeaseStore;
  repositoryContextResolver: WorkerRepositoryContextResolver;
  publisherFactory: WorkerCheckRunPublisherFactory;
  executionProvider: IsolatedExecutionProvider;
  leaseDurationSeconds?: number;
  heartbeatIntervalMs?: number;
  maxAttempts?: number;
  now?: () => Date;
}

export type WorkerProcessResult =
  | { status: "idle" }
  | { status: "completed"; jobId: string; state: WorkerExecutionOutcome["state"] }
  | { status: "stale-head"; jobId: string }
  | { status: "retryable-failure"; jobId: string; stage: "repository-context" | "check-run-running" }
  | { status: "lease-lost"; jobId: string }
  | { status: "terminal-publication-failed"; jobId: string; state: WorkerExecutionOutcome["state"] };

/**
 * One-iteration worker core. It does not start a polling loop or run commands
 * itself. The injected provider must be a separately audited container/VM
 * executor with network disabled, no secrets and an ephemeral workspace copy.
 */
export class GitHubAppJobWorker {
  private readonly leaseDurationSeconds: number;
  private readonly heartbeatIntervalMs: number;
  private readonly maxAttempts: number;
  private readonly now: () => Date;

  constructor(private readonly options: GitHubAppJobWorkerOptions) {
    if (!options || typeof options.workerId !== "string" ||
        !/^[A-Za-z0-9._-]{1,100}$/.test(options.workerId)) {
      throw new TypeError("workerId must be a safe identifier");
    }
    if (!options.leaseStore ||
        typeof options.leaseStore.claimNextQueuedJob !== "function" ||
        typeof options.leaseStore.renewJobLease !== "function" ||
        typeof options.leaseStore.completeJob !== "function") {
      throw new TypeError("Job lease store is required");
    }
    if (!options.repositoryContextResolver ||
        typeof options.repositoryContextResolver.resolve !== "function") {
      throw new TypeError("Repository context resolver is required");
    }
    if (!options.publisherFactory || typeof options.publisherFactory.create !== "function") {
      throw new TypeError("Check Run publisher factory is required");
    }
    assertIsolatedProvider(options.executionProvider);

    this.leaseDurationSeconds = options.leaseDurationSeconds ?? 60;
    if (!Number.isSafeInteger(this.leaseDurationSeconds) ||
        this.leaseDurationSeconds < 5 || this.leaseDurationSeconds > 86_400) {
      throw new TypeError("leaseDurationSeconds must be between 5 and 86400");
    }
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ??
      Math.max(1_000, Math.floor(this.leaseDurationSeconds * 1_000 / 3));
    if (!Number.isSafeInteger(this.heartbeatIntervalMs) ||
        this.heartbeatIntervalMs < 100 ||
        this.heartbeatIntervalMs >= this.leaseDurationSeconds * 500) {
      throw new TypeError("heartbeatIntervalMs must be positive and less than half the lease duration");
    }
    this.maxAttempts = options.maxAttempts ?? 3;
    if (!Number.isSafeInteger(this.maxAttempts) || this.maxAttempts < 1 || this.maxAttempts > 100) {
      throw new TypeError("maxAttempts must be between 1 and 100");
    }
    this.now = options.now ?? (() => new Date());
  }

  async processNext(): Promise<WorkerProcessResult> {
    const claimedAt = this.now().toISOString();
    const job = await this.options.leaseStore.claimNextQueuedJob({
      workerId: this.options.workerId,
      now: claimedAt,
      leaseDurationSeconds: this.leaseDurationSeconds,
      maxAttempts: this.maxAttempts
    });
    if (!job) return { status: "idle" };
    validateLeasedJob(job, this.options.workerId, claimedAt);

    const controller = new AbortController();
    let leaseLost = false;
    let heartbeatBusy = false;
    let heartbeatTask: Promise<void> = Promise.resolve();
    const heartbeat = setInterval(() => {
      if (heartbeatBusy || leaseLost) return;
      heartbeatBusy = true;
      heartbeatTask = this.options.leaseStore.renewJobLease({
        jobId: job.id,
        workerId: this.options.workerId,
        leaseGeneration: job.leaseGeneration,
        now: this.now().toISOString(),
        leaseDurationSeconds: this.leaseDurationSeconds
      }).then(renewed => {
        if (!renewed) {
          leaseLost = true;
          controller.abort();
        }
      }).catch(() => {
        leaseLost = true;
        controller.abort();
      }).finally(() => {
        heartbeatBusy = false;
      });
    }, this.heartbeatIntervalMs);

    const stopHeartbeat = async (): Promise<boolean> => {
      clearInterval(heartbeat);
      await heartbeatTask;
      return leaseLost;
    };
    const publisherFor = (installationId: number) =>
      this.options.publisherFactory.create(installationId);

    try {
      let repository: WorkerRepositoryContext;
      try {
        repository = await this.options.repositoryContextResolver.resolve(job);
        validateRepositoryContext(repository, job);
      } catch {
        const lost = await stopHeartbeat();
        return lost
          ? { status: "lease-lost", jobId: job.id }
          : { status: "retryable-failure", jobId: job.id, stage: "repository-context" };
      }
      if (leaseLost || controller.signal.aborted) return { status: "lease-lost", jobId: job.id };

      const publisher = publisherFor(repository.installationId);
      if (repository.currentHeadSha.toLowerCase() !== job.headSha.toLowerCase()) {
        if (await stopHeartbeat()) return { status: "lease-lost", jobId: job.id };
        const completed = await this.options.leaseStore.completeJob({
          jobId: job.id,
          workerId: this.options.workerId,
          leaseGeneration: job.leaseGeneration,
          now: this.now().toISOString(),
          state: "cancelled",
          errorCode: "stale_head"
        });
        if (!completed) return { status: "lease-lost", jobId: job.id };
        try {
          await publisher.publish({
            job: { ...job, state: "cancelled", updatedAt: this.now().toISOString() },
            installationId: repository.installationId,
            repositoryId: repository.repositoryId,
            currentHeadSha: repository.currentHeadSha,
            now: this.now().toISOString(),
            workerId: this.options.workerId,
            leaseGeneration: job.leaseGeneration
          });
          return { status: "stale-head", jobId: job.id };
        } catch {
          return { status: "terminal-publication-failed", jobId: job.id, state: "cancelled" };
        }
      }

      try {
        await publisher.publish({
          job,
          installationId: repository.installationId,
          repositoryId: repository.repositoryId,
          currentHeadSha: repository.currentHeadSha,
          now: this.now().toISOString(),
          workerId: this.options.workerId,
          leaseGeneration: job.leaseGeneration
        });
      } catch {
        const lost = await stopHeartbeat();
        return lost
          ? { status: "lease-lost", jobId: job.id }
          : { status: "retryable-failure", jobId: job.id, stage: "check-run-running" };
      }
      if (leaseLost || controller.signal.aborted) return { status: "lease-lost", jobId: job.id };

      let outcome: WorkerExecutionOutcome;
      try {
        outcome = await this.options.executionProvider.execute({
          job,
          repository,
          signal: controller.signal
        });
        validateOutcome(outcome);
      } catch {
        outcome = { state: "failure", errorCode: "execution_provider_failed" };
      }

      let finalRepository: WorkerRepositoryContext;
      try {
        finalRepository = await this.options.repositoryContextResolver.resolve(job);
        validateRepositoryContext(finalRepository, job);
      } catch {
        const lost = await stopHeartbeat();
        return lost
          ? { status: "lease-lost", jobId: job.id }
          : { status: "retryable-failure", jobId: job.id, stage: "repository-context" };
      }

      const headSuperseded = finalRepository.currentHeadSha.toLowerCase() !== job.headSha.toLowerCase();
      const finalOutcome: WorkerExecutionOutcome = headSuperseded
        ? { state: "cancelled", errorCode: "stale_head" }
        : outcome;

      if (await stopHeartbeat()) return { status: "lease-lost", jobId: job.id };
      const completed = await this.options.leaseStore.completeJob({
        jobId: job.id,
        workerId: this.options.workerId,
        leaseGeneration: job.leaseGeneration,
        now: this.now().toISOString(),
        state: finalOutcome.state,
        ...(finalOutcome.errorCode ? { errorCode: finalOutcome.errorCode } : {})
      });
      if (!completed) return { status: "lease-lost", jobId: job.id };

      const finalPublisher = publisherFor(finalRepository.installationId);
      try {
        await finalPublisher.publish({
          job: { ...job, state: finalOutcome.state, updatedAt: this.now().toISOString() },
          installationId: finalRepository.installationId,
          repositoryId: finalRepository.repositoryId,
          currentHeadSha: finalRepository.currentHeadSha,
          now: this.now().toISOString(),
          workerId: this.options.workerId,
          leaseGeneration: job.leaseGeneration
        });
      } catch {
        return {
          status: "terminal-publication-failed",
          jobId: job.id,
          state: finalOutcome.state
        };
      }
      return headSuperseded
        ? { status: "stale-head", jobId: job.id }
        : { status: "completed", jobId: job.id, state: finalOutcome.state };
    } finally {
      await stopHeartbeat();
    }
  }
}

function assertIsolatedProvider(provider: IsolatedExecutionProvider): void {
  if (!provider || typeof provider.execute !== "function" ||
      !provider.capabilities ||
      (provider.capabilities.isolation !== "container" &&
       provider.capabilities.isolation !== "virtual-machine") ||
      provider.capabilities.network !== "disabled" ||
      provider.capabilities.secrets !== "none" ||
      provider.capabilities.workspace !== "ephemeral-copy") {
    throw new TypeError("Worker requires an isolated provider with network disabled, no secrets and an ephemeral workspace copy");
  }
}

function validateRepositoryContext(context: WorkerRepositoryContext, job: PipelineJob): void {
  if (!context || !Number.isSafeInteger(context.installationId) || context.installationId <= 0 ||
      !Number.isSafeInteger(context.repositoryId) || context.repositoryId <= 0 ||
      !/^[a-f0-9]{40}$/i.test(context.currentHeadSha) ||
      context.installationId !== job.installationId ||
      context.repositoryId !== job.repositoryId) {
    throw new TypeError("Repository context is invalid");
  }
}

function validateOutcome(outcome: WorkerExecutionOutcome): void {
  if (!outcome || !["success", "failure", "cancelled"].includes(outcome.state)) {
    throw new TypeError("Execution provider returned a non-terminal outcome");
  }
  if (outcome.errorCode !== undefined && !/^[a-z0-9_.-]{1,80}$/.test(outcome.errorCode)) {
    throw new TypeError("Execution provider returned an unsafe error code");
  }
}

function validateLeasedJob(job: LeasedPipelineJob, workerId: string, now: string): void {
  const validIdentity = job &&
    Number.isSafeInteger(job.installationId) && job.installationId > 0 &&
    Number.isSafeInteger(job.repositoryId) && job.repositoryId > 0 &&
    typeof job.repository === "string" && /^[^/\s]+\/[^/\s]+$/.test(job.repository) &&
    Number.isSafeInteger(job.pullRequestNumber) && job.pullRequestNumber > 0 &&
    typeof job.headSha === "string" && /^[a-f0-9]{40}$/i.test(job.headSha) &&
    job.id === [job.installationId, job.repositoryId, job.repository.toLowerCase(),
      job.pullRequestNumber, job.headSha.toLowerCase()].join(":");
  if (!job || typeof job.id !== "string" || !job.id.trim() || !validIdentity ||
      job.state !== "running" ||
      job.leaseOwner !== workerId ||
      !Number.isSafeInteger(job.leaseGeneration) || job.leaseGeneration < 1 ||
      !Number.isSafeInteger(job.attemptCount) || job.attemptCount < 1 ||
      !Number.isFinite(Date.parse(job.leaseExpiresAt)) ||
      Date.parse(job.leaseExpiresAt) <= Date.parse(now)) {
    throw new TypeError("Claimed job lease is invalid or does not belong to this worker");
  }
}
