import type { Probot } from "probot";
import { InstallationTokenProvider, type InstallationTokenMinter } from "./installation-token-provider.js";
import type { PgPoolLike } from "./postgres-store.js";
import { createPostgresInstallationCheckRunOutbox } from "./installation-check-run-outbox.js";
import type { PostgresCheckRunOutbox } from "./postgres-check-run-outbox.js";
import type { InstallationCheckRunApiClient } from "./installation-check-run-outbox.js";
import { createInstallationChecksApi } from "./installation-checks-api.js";
import { GitHubCheckRunHttpTransport } from "./github-check-run-http-transport.js";
import { createPostgresCheckRunPublisher } from "./postgres-check-run-publisher.js";
import { PostgresQualityGateResultReader, publishStoredQualityGateResult } from "./quality-gate-check-run-finalizer.js";
import { runCheckRunOutboxLoop, type CheckRunOutboxRuntimeResult } from "./check-run-outbox-runtime.js";
import type { CheckRunOutboxBatchResult } from "./postgres-check-run-outbox.js";

interface ProbotInstallationAuthResult {
  token: string;
  expiresAt: string;
}

type ProbotInstallationChecksClientFactory = (
  token: string,
  installationId: number
) => InstallationCheckRunApiClient | Promise<InstallationCheckRunApiClient>;

interface ProbotAppOctokitAuth {
  auth(options: {
    type: "installation";
    installationId: number;
    refresh: true;
  }): Promise<ProbotInstallationAuthResult>;
}

type ProbotInstallationClientConstructor = new (options: {
  auth: { token: string };
  log: unknown;
  throttle: { enabled: false };
  request: { timeout: number };
}) => InstallationCheckRunApiClient;

interface ProbotOctokitBase {
  constructor: unknown;
  log: { child(bindings: Record<string, string>): unknown };
}

/**
 * Use Probot's own App-authenticated Octokit strategy to mint installation
 * access tokens. Probot owns the App credentials and its token cache; this
 * adapter only returns the short-lived token and expiry required by the
 * existing in-memory InstallationTokenProvider.
 */
export function createProbotInstallationTokenMinter(
  app: Pick<Probot, "auth">
): InstallationTokenMinter {
  let appOctokitPromise: ReturnType<Probot["auth"]> | undefined;

  return async (installationId) => {
    if (!Number.isSafeInteger(installationId) || installationId <= 0) {
      throw new TypeError("installationId must be a positive safe integer");
    }

    appOctokitPromise ??= app.auth();
    const appOctokit = await appOctokitPromise as unknown as ProbotAppOctokitAuth;
    const grant = await appOctokit.auth({
      type: "installation",
      installationId,
      // Bypass Probot/auth-app's independent token cache after our provider
      // has expired or invalidated its own cached credential.
      refresh: true
    });

    if (!grant || typeof grant.token !== "string" || !grant.token ||
        typeof grant.expiresAt !== "string" || !Number.isFinite(Date.parse(grant.expiresAt))) {
      throw new TypeError("Probot returned an invalid installation token grant");
    }

    return { token: grant.token, expiresAt: grant.expiresAt };
  };
}

/**
 * Build token-authenticated Octokit clients with Probot's configured
 * constructor/plugins. The token itself is supplied by the fenced,
 * installation-scoped InstallationTokenProvider and is never logged.
 */
export function createProbotInstallationChecksClientFactory(
  app: Pick<Probot, "auth">
): ProbotInstallationChecksClientFactory {
  let clientConfigurationPromise: Promise<{
    Octokit: ProbotInstallationClientConstructor;
    log: unknown;
  }> | undefined;

  return async (token, installationId) => {
    if (!token || token.trim() !== token || /[\r\n\t ]/.test(token)) {
      throw new TypeError("A valid installation token is required");
    }
    if (!Number.isSafeInteger(installationId) || installationId <= 0) {
      throw new TypeError("installationId must be a positive safe integer");
    }

    clientConfigurationPromise ??= app.auth().then((octokit) => {
      const base = octokit as unknown as ProbotOctokitBase;
      if (!base.log || typeof base.log.child !== "function") {
        throw new TypeError("Probot Octokit base client does not expose its configured logger");
      }
      return {
        Octokit: base.constructor as ProbotInstallationClientConstructor,
        log: base.log.child({ name: "github-installation" })
      };
    });
    const { Octokit, log } = await clientConfigurationPromise;
    // Preserve Probot request logging, but disable per-client throttling;
    // the outbox already owns bounded retries and serial processing.
    const client = new Octokit({
      auth: { token },
      log,
      throttle: { enabled: false },
      // Octokit request timeout bounds installation API calls (repo/PR lookups,
      // Checks pagination, and create/get/update) without retrying ambiguous POSTs.
      request: { timeout: 30_000 }
    });

    if (!client?.rest?.checks || !client?.rest?.pulls || !client?.rest?.repos) {
      throw new TypeError("Probot Octokit constructor does not expose Checks, Pull Requests and Repositories APIs");
    }
    return client;
  };
}

export interface ProbotPostgresCheckRunOutboxOptions {
  app: Pick<Probot, "auth">;
  pool: PgPoolLike;
  installationId: number;
}

/**
 * Production-oriented composition for one hosted outbox process. Probot owns
 * App credentials, the token provider fences and caches installation tokens,
 * and the PostgreSQL registry remains the authority for repository ownership.
 */
export function createProbotPostgresInstallationCheckRunOutbox(
  options: ProbotPostgresCheckRunOutboxOptions
): PostgresCheckRunOutbox {
  if (!options || !options.app || !options.pool ||
      typeof options.pool.connect !== "function" ||
      !Number.isSafeInteger(options.installationId) || options.installationId <= 0) {
    throw new TypeError("Probot app, PostgreSQL pool and positive installationId are required");
  }

  const tokenProvider = new InstallationTokenProvider(
    createProbotInstallationTokenMinter(options.app)
  );
  const finalizeQualityGate = createProbotPostgresQualityGateFinalizer({
    app: options.app,
    pool: options.pool,
    installationId: options.installationId
  });
  return createPostgresInstallationCheckRunOutbox({
    pool: options.pool,
    installationId: options.installationId,
    tokenProvider,
    createClient: createProbotInstallationChecksClientFactory(options.app),
    finalizeQualityGate
  });
}

export interface RunProbotPostgresCheckRunOutboxOptions extends ProbotPostgresCheckRunOutboxOptions {
  /** Required host shutdown signal; the loop waits for any in-flight batch to settle. */
  signal: AbortSignal;
  pollIntervalMs?: number;
  onBatch?: (result: CheckRunOutboxBatchResult) => void | Promise<void>;
  onError?: (error: unknown) => void | Promise<void>;
}

/**
 * Run the complete Probot + PostgreSQL + installation-scoped Check Run outbox
 * composition under an explicit host-owned shutdown signal. The caller still
 * owns pool lifecycle, Probot startup, migrations, process supervision and
 * readiness; this helper never starts listening or hides startup failures.
 */
export async function runProbotPostgresInstallationCheckRunOutbox(
  options: RunProbotPostgresCheckRunOutboxOptions
): Promise<CheckRunOutboxRuntimeResult> {
  if (!options?.signal || typeof options.signal.aborted !== "boolean") {
    throw new TypeError("an AbortSignal is required to supervise the outbox process");
  }
  const { signal, pollIntervalMs, onBatch, onError, ...composition } = options;
  const processor = createProbotPostgresInstallationCheckRunOutbox(composition);
  return runCheckRunOutboxLoop({
    processor,
    signal,
    ...(pollIntervalMs === undefined ? {} : { pollIntervalMs }),
    ...(onBatch ? { onBatch } : {}),
    ...(onError ? { onError } : {})
  });
}

export interface ProbotPostgresQualityGateFinalizerOptions {
  app: Pick<Probot, "auth">;
  pool: PgPoolLike;
  /** One finalizer process is scoped to one GitHub App installation. */
  installationId: number;
}

/**
 * Compose the trusted terminal Quality Gate artifact reader with the real
 * Probot-authenticated GitHub Checks transport. Repository IDs and current PR
 * heads are re-read through the installation API for every publication.
 */
export function createProbotPostgresQualityGateFinalizer(
  options: ProbotPostgresQualityGateFinalizerOptions
): (input: { jobId: string; workerId: string; leaseGeneration: number }) =>
  Promise<Awaited<ReturnType<typeof publishStoredQualityGateResult>>> {
  if (!options || !options.app || !options.pool ||
      typeof options.pool.connect !== "function" ||
      !Number.isSafeInteger(options.installationId) || options.installationId <= 0) {
    throw new TypeError("Probot app, PostgreSQL pool and positive installationId are required");
  }

  const tokenProvider = new InstallationTokenProvider(
    createProbotInstallationTokenMinter(options.app)
  );
  const createClient = createProbotInstallationChecksClientFactory(options.app);
  const checksApi = createInstallationChecksApi({
    installationId: options.installationId,
    tokenProvider,
    createClient
  });
  const publisher = createPostgresCheckRunPublisher({
    pool: options.pool,
    transport: new GitHubCheckRunHttpTransport(checksApi)
  });
  const reader = new PostgresQualityGateResultReader(options.pool);

  return async input => {
    const stored = await reader.getTerminalResult(input);
    if (!stored) return { status: "not-ready" };
    const parts = splitRepository(stored.job.repository);
    const token = await tokenProvider.getToken(options.installationId);
    const client = await createClient(token, options.installationId);
    try {
      const [repository, pullRequest] = await Promise.all([
        client.rest.repos.get({ owner: parts.owner, repo: parts.repo }),
        client.rest.pulls.get({
          owner: parts.owner,
          repo: parts.repo,
          pull_number: stored.job.pullRequestNumber
        })
      ]);
      const repositoryId = repository.data.id;
      const fullName = repository.data.full_name;
      const pull = pullRequest.data;
      if (!Number.isSafeInteger(repositoryId) || Number(repositoryId) <= 0 ||
          typeof fullName !== "string" ||
          fullName.toLowerCase() !== stored.job.repository.toLowerCase() ||
          pull.number !== stored.job.pullRequestNumber ||
          typeof pull.head?.sha !== "string" || !/^[a-f0-9]{40}$/i.test(pull.head.sha)) {
        throw new TypeError("GitHub returned malformed repository or pull request context");
      }
      return publishStoredQualityGateResult(input, {
        reader,
        publisher,
        installationId: options.installationId,
        repositoryId: Number(repositoryId),
        currentHead: {
          getCurrentHeadSha: async ({ repository: fullNameForHead, pullRequestNumber }) => {
            const currentParts = splitRepository(fullNameForHead);
            const current = await client.rest.pulls.get({
              owner: currentParts.owner,
              repo: currentParts.repo,
              pull_number: pullRequestNumber
            });
            return typeof current.data.head?.sha === "string"
              ? current.data.head.sha
              : undefined;
          }
        }
      });
    } catch (error) {
      const status = error && typeof error === "object"
        ? (error as { status?: unknown }).status
        : undefined;
      if (status === 401) tokenProvider.invalidate(options.installationId);
      throw error;
    }
  };
}

function splitRepository(value: string): { owner: string; repo: string } {
  if (typeof value !== "string" || value.length > 140 ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) {
    throw new TypeError("repository must use the owner/repository format");
  }
  const [owner, repo] = value.split("/");
  if (!owner || !repo || owner === "." || owner === ".." || repo === "." || repo === ".." ||
      owner.length > 39 || repo.length > 100) {
    throw new TypeError("repository contains an invalid owner or repository segment");
  }
  return { owner, repo };
}
