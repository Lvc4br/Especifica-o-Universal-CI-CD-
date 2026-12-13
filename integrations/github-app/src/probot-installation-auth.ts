import type { Probot } from "probot";
import type { InstallationTokenMinter } from "./installation-token-provider.js";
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
  }): Promise<ProbotInstallationAuthResult>;
}

type ProbotInstallationClientConstructor = new (options: {
  auth: string;
}) => InstallationCheckRunApiClient;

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
      installationId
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

    constructorPromise ??= app.auth().then((octokit) =>
      octokit.constructor as unknown as ProbotInstallationClientConstructor
    );
    const Octokit = await constructorPromise;
    const client = new Octokit({ auth: token });

    if (!client?.rest?.checks || !client?.rest?.pulls) {
      throw new TypeError("Probot Octokit constructor does not expose Checks and Pull Requests APIs");
    }
    return client;
  };
}
