import type {
  InstallationTokenGrant,
  InstallationTokenMinter
} from "./installation-token-provider.js";

export interface GitHubAppInstallationAuthResult {
  token: string;
  expiresAt: string;
}

export interface GitHubAppAuthStrategy {
  auth(input: {
    type: "installation";
    installationId: number;
  }): Promise<GitHubAppInstallationAuthResult>;
}

export interface GitHubAppAuthFactoryOptions {
  appId: number;
  privateKey: string;
}

export type GitHubAppAuthFactory = (
  options: GitHubAppAuthFactoryOptions
) => GitHubAppAuthStrategy;

export interface GitHubAppInstallationTokenMinterOptions
  extends GitHubAppAuthFactoryOptions {
  createAuth: GitHubAppAuthFactory;
}

/**
 * Adapt an Octokit-compatible createAppAuth factory to the token provider.
 *
 * The host supplies the private key from its secret manager. This adapter
 * requests only an installation token for the specified installation and
 * does not persist, cache, or log credentials.
 */
export function createGitHubAppInstallationTokenMinter(
  options: GitHubAppInstallationTokenMinterOptions
): InstallationTokenMinter {
  if (!Number.isSafeInteger(options.appId) || options.appId <= 0) {
    throw new TypeError("appId must be a positive safe integer");
  }
  if (typeof options.privateKey !== "string" || !options.privateKey.trim()) {
    throw new TypeError("GitHub App private key is required");
  }
  if (typeof options.createAuth !== "function") {
    throw new TypeError("createAuth factory is required");
  }

  const strategy = options.createAuth({
    appId: options.appId,
    privateKey: options.privateKey
  });
  if (!strategy || typeof strategy.auth !== "function") {
    throw new TypeError("GitHub App auth factory returned an invalid strategy");
  }

  return async (installationId: number): Promise<InstallationTokenGrant> => {
    if (!Number.isSafeInteger(installationId) || installationId <= 0) {
      throw new TypeError("installationId must be a positive safe integer");
    }
    const grant = await strategy.auth({
      type: "installation",
      installationId
    });
    if (!grant || typeof grant.token !== "string" ||
        typeof grant.expiresAt !== "string") {
      throw new TypeError("GitHub App auth strategy returned an invalid installation grant");
    }
    return { token: grant.token, expiresAt: grant.expiresAt };
  };
}
