import type { InstallationScopedCheckRunPublisher } from "./installation-scoped-check-run-publisher.js";
import type { PendingTerminalCheckRunJob, TerminalCheckRunReconciliationStore } from "./terminal-check-run-reconciliation-store.js";
import type { WorkerRepositoryContextResolver } from "./github-app-job-worker.js";

export interface TerminalCheckRunPublisherFactory {
  create(installationId: number): InstallationScopedCheckRunPublisher;
}

export interface TerminalCheckRunReconcilerOptions {
  store: TerminalCheckRunReconciliationStore;
  repositoryContextResolver: WorkerRepositoryContextResolver;
  publisherFactory: TerminalCheckRunPublisherFactory;
  workerId: string;
  batchSize?: number;
  now?: () => Date;
}

export interface TerminalCheckRunReconciliationResult {
  attempted: number;
  published: number;
  failed: number;
  failedJobIds: string[];
}

/**
 * Replays terminal Check Run publication from durable job state.
 *
 * A successful remote update followed by a database marker failure is safe:
 * the next pass reads the already-completed Check Run, verifies its immutable
 * state, and writes the publication marker. No repository code is executed.
 */
export class TerminalCheckRunReconciler {
  private readonly batchSize: number;
  private readonly now: () => Date;

  constructor(private readonly options: TerminalCheckRunReconcilerOptions) {
    if (!options || !options.store ||
        typeof options.store.listPendingTerminalJobs !== "function" ||
        typeof options.store.markTerminalCheckRunPublished !== "function") {
      throw new TypeError("Terminal reconciliation store is required");
    }
    if (!options.repositoryContextResolver ||
        typeof options.repositoryContextResolver.resolve !== "function") {
      throw new TypeError("Repository context resolver is required");
    }
    if (!options.publisherFactory || typeof options.publisherFactory.create !== "function") {
      throw new TypeError("Terminal Check Run publisher factory is required");
    }
    if (typeof options.workerId !== "string" || !/^[A-Za-z0-9._-]{1,100}$/.test(options.workerId)) {
      throw new TypeError("workerId must be a safe identifier");
    }
    this.batchSize = options.batchSize ?? 50;
    if (!Number.isSafeInteger(this.batchSize) || this.batchSize < 1 || this.batchSize > 500) {
      throw new TypeError("batchSize must be between 1 and 500");
    }
    this.now = options.now ?? (() => new Date());
  }

  async reconcileBatch(): Promise<TerminalCheckRunReconciliationResult> {
    const jobs = await this.options.store.listPendingTerminalJobs(this.batchSize);
    const result: TerminalCheckRunReconciliationResult = {
      attempted: jobs.length,
      published: 0,
      failed: 0,
      failedJobIds: []
    };

    for (const job of jobs) {
      try {
        await this.reconcileOne(job);
        result.published += 1;
      } catch {
        result.failed += 1;
        result.failedJobIds.push(job.id);
      }
    }
    return result;
  }

  private async reconcileOne(job: PendingTerminalCheckRunJob): Promise<void> {
    const context = await this.options.repositoryContextResolver.resolve(job);
    validateContext(context);
    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw new TypeError("Reconciliation clock returned an invalid date");
    }
    const timestamp = now.toISOString();
    const publisher = this.options.publisherFactory.create(context.installationId);
    const remote = await publisher.publish({
      job,
      installationId: context.installationId,
      repositoryId: context.repositoryId,
      currentHeadSha: context.currentHeadSha,
      now: timestamp,
      workerId: this.options.workerId,
      leaseGeneration: job.leaseGeneration
    });
    const marked = await this.options.store.markTerminalCheckRunPublished({
      jobId: job.id,
      checkRunId: remote.id,
      publishedAt: timestamp
    });
    if (!marked) throw new Error("Terminal publication marker could not be persisted");
  }
}

function validateContext(context: Awaited<ReturnType<WorkerRepositoryContextResolver["resolve"]>>): void {
  if (!context || !Number.isSafeInteger(context.installationId) || context.installationId <= 0 ||
      !Number.isSafeInteger(context.repositoryId) || context.repositoryId <= 0 ||
      !/^[a-f0-9]{40}$/i.test(context.currentHeadSha)) {
    throw new TypeError("Resolved repository context is invalid");
  }
}
