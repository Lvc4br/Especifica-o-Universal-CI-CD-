import type { Probot } from "probot";
import { InstallationTokenProvider, type InstallationTokenMinter } from "./installation-token-provider.js";
import type { PgPoolLike } from "./postgres-store.js";
import { createPostgresInstallationCheckRunOutbox } from "./installation-check-run-outbox.js";
import type { PostgresCheckRunOutbox } from "./postgres-check-run-outbox.js";
import type { InstallationChecksClientFactory } from "./installation-checks-api.js";
import type { InstallationCheckRunApiClient } from "./installation-check-run-outbox.js";

interface ProbotInstallationAuthResult {
  token: string;
  expiresAt: string;
}

interface ProbotAppOctokitAuth {
  auth(options: {
    type: "installation";
    installationId: number;
    refresh: true;
  }): Promise<ProbotInstallationAuthResult>;
}

type ProbotInstallationClientConstructor = new (options: {
  auth: string;
  log: unknown;
  throttle: { enabled: false };
}) => InstallationCheckRunApiClient;

interface ProbotOctokitBase {
  constructor: ProbotInstallationClientConstructor;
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
): InstallationChecksClientFactory {
  let constructorPromise: Promise<ProbotInstallationClientConstructor> | undefined;

  return async (token, installationId) => {
    if (!token || token.trim() !== token || /[\\r\\n\\t ]/.test(token)) {
      throw new TypeError("A valid installation token is required");
    }
    if (!Number.isSafeInteger(installationId) || installationId <= 0) {
      throw new TypeError("installationId must be a positive safe integer");
    }

    constructorPromise ??= app.auth().then((octokit) => {
      const base = octokit as unknown as ProbotOctokitBase;
      if (!base.log || typeof base.log.child !== "function") {
        throw new TypeError("Probot Octokit base client does not expose its configured logger");
      }
      // Preserve Probot request logging, but disable per-client throttling;
      // the outbox already owns bounded retries and serial processing.
      const configuredConstructor = base.constructor;
      const logger = base.log.child({ name: "github-installation" });
      return class extends (configuredConstructor as new (options: {
        auth: string; log: unknown; throttle: { enabled: false };
      }) => InstallationCheckRunApiClient) {
        constructor(options: { auth: string }) {
          super({ ...options, log: logger, throttle: { enabled: false } });
        }
      };
    });
    const Octokit = await constructorPromise;
    const client = new Octokit({ auth: token });

    if (!client?.rest?.checks || !client?.rest?.pulls) {
      throw new TypeError("Probot Octokit constructor does not expose Checks and Pull Requests APIs");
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
  return createPostgresInstallationCheckRunOutbox({
    pool: options.pool,
    installationId: options.installationId,
    tokenProvider,
    createClient: createProbotInstallationChecksClientFactory(options.app)
  });
}
