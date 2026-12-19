import { createInstallationChecksApi, type InstallationTokenAccess } from "./installation-checks-api.js";
import { GitHubCheckRunHttpTransport, type GitHubChecksApi } from "./github-check-run-http-transport.js";
import {
  GitHubCheckRunOutboxContextResolver,
  type GitHubPullRequestLookupApi
} from "./github-check-run-outbox-context.js";
import { createPostgresCheckRunPublisher } from "./postgres-check-run-publisher.js";
import { PostgresCheckRunOutbox } from "./postgres-check-run-outbox.js";
import type { PgPoolLike } from "./postgres-store.js";
import { PostgresInstallationRepositoryStore } from "./postgres-installation-repository-store.js";
import type { GitHubApiRetryOptions } from "./github-api-retry.js";
import { runCheckRunOutboxLoop, type CheckRunOutboxRuntimeResult } from "./check-run-outbox-runtime.js";
import type { CheckRunOutboxBatchResult } from "./postgres-check-run-outbox.js";

export type InstallationCheckRunApiClient = GitHubChecksApi & GitHubPullRequestLookupApi;

export interface InstallationCheckRunOutboxOptions {
  pool: PgPoolLike;
  /** One process instance is scoped to one GitHub App installation. */
  installationId: number;
  tokenProvider: InstallationTokenAccess;
  createClient(token: string, installationId: number): InstallationCheckRunApiClient | Promise<InstallationCheckRunApiClient>;
  /** Must verify that the target repository is linked to this installation in trusted host state. */
  resolveInstallationId(repository: string): Promise<number | undefined>;
  retry?: GitHubApiRetryOptions;
  batchSize?: number;
  claimTtlSeconds?: number;
  baseBackoffSeconds?: number;
  maxBackoffSeconds?: number;
  now?: () => Date;
  finalizeQualityGate?: (input: { jobId: string; workerId: string; leaseGeneration: number }) => Promise<
    { status: "published" } | { status: "superseded" } | { status: "not-ready" }
  >;
}

/**
 * Compose a single-installation outbox worker. The host still owns scheduling,
 * database lifecycle, secret-backed token minting and shutdown.
 */
export function createInstallationCheckRunOutbox(
  options: InstallationCheckRunOutboxOptions
): PostgresCheckRunOutbox {
  if (!options || !Number.isSafeInteger(options.installationId) || options.installationId <= 0) {
    throw new TypeError("a positive installationId is required");
  }
  if (!options.pool || typeof options.pool.connect !== "function" ||
      !options.tokenProvider || typeof options.tokenProvider.getToken !== "function" ||
      typeof options.tokenProvider.invalidate !== "function" ||
      typeof options.createClient !== "function" ||
      typeof options.resolveInstallationId !== "function") {
    throw new TypeError("pool, installation token provider, client factory and trusted installation resolver are required");
  }
  const checksApi = createInstallationChecksApi({
    installationId: options.installationId,
    tokenProvider: options.tokenProvider,
    createClient: options.createClient
  });
  const publisher = createPostgresCheckRunPublisher({
    pool: options.pool,
    transport: new GitHubCheckRunHttpTransport(checksApi, options.retry)
  });
  const contextResolver = new GitHubCheckRunOutboxContextResolver({
    tokenProvider: options.tokenProvider,
    resolveInstallationId: async repository => {
      const resolved = await options.resolveInstallationId(repository);
      if (resolved !== options.installationId) return undefined;
      return resolved;
    },
    createClient: options.createClient,
    now: options.now
  });
  return new PostgresCheckRunOutbox({
    pool: options.pool,
    publisher,
    contextResolver,
    ...(options.finalizeQualityGate ? { finalizeQualityGate: options.finalizeQualityGate } : {}),
    ...(options.batchSize !== undefined ? { batchSize: options.batchSize } : {}),
    ...(options.claimTtlSeconds !== undefined ? { claimTtlSeconds: options.claimTtlSeconds } : {}),
    ...(options.baseBackoffSeconds !== undefined ? { baseBackoffSeconds: options.baseBackoffSeconds } : {}),
    ...(options.maxBackoffSeconds !== undefined ? { maxBackoffSeconds: options.maxBackoffSeconds } : {})
  });
}

export interface RunInstallationCheckRunOutboxOptions extends InstallationCheckRunOutboxOptions {
  signal?: AbortSignal;
  pollIntervalMs?: number;
  onBatch?: (result: CheckRunOutboxBatchResult) => void | Promise<void>;
  onError?: (error: unknown) => void | Promise<void>;
}

/** Construct and run the installation-scoped worker until its host signal aborts. */
export async function runInstallationCheckRunOutboxWorker(
  options: RunInstallationCheckRunOutboxOptions
): Promise<CheckRunOutboxRuntimeResult> {
  const { signal, pollIntervalMs, onBatch, onError, ...composition } = options;
  const processor = createInstallationCheckRunOutbox(composition);
  return runCheckRunOutboxLoop({
    processor,
    ...(signal ? { signal } : {}),
    ...(pollIntervalMs !== undefined ? { pollIntervalMs } : {}),
    ...(onBatch ? { onBatch } : {}),
    ...(onError ? { onError } : {})
  });
}

export interface PostgresInstallationCheckRunOutboxOptions
  extends Omit<InstallationCheckRunOutboxOptions, "resolveInstallationId"> {}

/**
 * Compose an installation-scoped outbox worker using the durable repository
 * registry populated by verified Probot installation webhooks. Missing or
 * ambiguous repository ownership remains fail-closed in the registry store.
 */
export function createPostgresInstallationCheckRunOutbox(
  options: PostgresInstallationCheckRunOutboxOptions
): PostgresCheckRunOutbox {
  const registry = new PostgresInstallationRepositoryStore(options.pool);
  return createInstallationCheckRunOutbox({
    ...options,
    resolveInstallationId: repository => registry.resolveInstallationId(repository)
  });
}

export interface RunPostgresInstallationCheckRunOutboxOptions
  extends Omit<RunInstallationCheckRunOutboxOptions, "resolveInstallationId"> {}

/** Run the registry-backed installation worker until the host aborts it. */
export async function runPostgresInstallationCheckRunOutboxWorker(
  options: RunPostgresInstallationCheckRunOutboxOptions
): Promise<CheckRunOutboxRuntimeResult> {
  const { signal, pollIntervalMs, onBatch, onError, ...composition } = options;
  const processor = createPostgresInstallationCheckRunOutbox(composition);
  return runCheckRunOutboxLoop({
    processor,
    ...(signal ? { signal } : {}),
    ...(pollIntervalMs !== undefined ? { pollIntervalMs } : {}),
    ...(onBatch ? { onBatch } : {}),
    ...(onError ? { onError } : {})
  });
}

