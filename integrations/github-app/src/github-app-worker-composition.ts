import type { PgPoolLike } from "./postgres-store.js";
import type { InstallationTokenProvider } from "./installation-token-provider.js";
import type { GitHubCheckRunApiClient } from "./github-check-run-http-transport.js";
import type { GitHubApiRetryOptions } from "./github-api-retry.js";
import type { WorkerRepositoryContextResolver, IsolatedExecutionProvider } from "./github-app-job-worker.js";
import {
  GitHubAppJobWorker,
  type GitHubAppJobWorkerOptions
} from "./github-app-job-worker.js";
import { PostgresJobLeaseStore } from "./lease-store.js";
import { PostgresCheckRunPublicationStore } from "./check-run-publication-store.js";
import { PostgresCheckRunPublicationAuthorizer } from "./postgres-check-run-publication-authorizer.js";
import { createInstallationScopedCheckRunPublisher } from "./installation-scoped-check-run-publisher.js";

export interface GitHubAppWorkerCompositionOptions {
  pool: PgPoolLike;
  workerId: string;
  tokenProvider: Pick<InstallationTokenProvider, "getToken" | "invalidate" | "clear">;
  createClient: (installationToken: string) => GitHubCheckRunApiClient;
  repositoryContextResolver: WorkerRepositoryContextResolver;
  executionProvider: IsolatedExecutionProvider;
  retryOptions?: GitHubApiRetryOptions;
  leaseDurationSeconds?: number;
  heartbeatIntervalMs?: number;
  maxAttempts?: number;
  now?: () => Date;
}

export interface GitHubAppWorkerComposition {
  worker: GitHubAppJobWorker;
  /** Clears cached installation tokens. The database pool remains host-owned. */
  dispose(): void;
}

/**
 * Compose the PostgreSQL lease/publication stores, current-state authorizer,
 * installation-scoped Checks API publisher and one-iteration worker. It does
 * not create Probot, fetch secrets, start a polling loop or execute code itself.
 */
export function createGitHubAppWorkerComposition(
  options: GitHubAppWorkerCompositionOptions
): GitHubAppWorkerComposition {
  if (!options || !options.pool || typeof options.pool.connect !== "function") {
    throw new TypeError("PostgreSQL pool is required");
  }
  if (!options.tokenProvider || typeof options.tokenProvider.getToken !== "function" ||
      typeof options.tokenProvider.invalidate !== "function" ||
      typeof options.tokenProvider.clear !== "function") {
    throw new TypeError("Installation token provider with clear() is required");
  }
  if (typeof options.createClient !== "function") {
    throw new TypeError("Checks API client factory is required");
  }

  const leaseStore = new PostgresJobLeaseStore(options.pool);
  const publicationStore = new PostgresCheckRunPublicationStore(options.pool);
  const authorizer = new PostgresCheckRunPublicationAuthorizer(options.pool);
  const workerOptions: GitHubAppJobWorkerOptions = {
    workerId: options.workerId,
    leaseStore,
    repositoryContextResolver: options.repositoryContextResolver,
    publisherFactory: {
      create: installationId => createInstallationScopedCheckRunPublisher({
        installationId,
        tokenProvider: options.tokenProvider,
        createClient: options.createClient,
        store: publicationStore,
        authorizer,
        retryOptions: options.retryOptions
      })
    },
    executionProvider: options.executionProvider,
    ...(options.leaseDurationSeconds !== undefined
      ? { leaseDurationSeconds: options.leaseDurationSeconds }
      : {}),
    ...(options.heartbeatIntervalMs !== undefined
      ? { heartbeatIntervalMs: options.heartbeatIntervalMs }
      : {}),
    ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
    ...(options.now ? { now: options.now } : {})
  };
  const worker = new GitHubAppJobWorker(workerOptions);
  return {
    worker,
    dispose: () => options.tokenProvider.clear()
  };
}
