import type { InstallationTokenGrant, InstallationTokenMinter } from "./installation-token-provider.js";

export interface ProbotInstallationAuthResult {
  token: string;
  expiresAt: string;
}

/**
 * Narrow adapter for Probot's installation auth callback.
 * The host owns App ID/private-key retrieval and Probot configuration. This
 * module requests no additional permissions and never logs or persists tokens.
 */
export type ProbotInstallationAuth = (
  installationId: number
) => Promise<ProbotInstallationAuthResult>;

export function createProbotInstallationTokenMinter(
  auth: ProbotInstallationAuth
): InstallationTokenMinter {
  if (typeof auth !== "function") {
    throw new TypeError("Probot installation auth callback is required");
  }
  return async (installationId: number): Promise<InstallationTokenGrant> => {
    if (!Number.isSafeInteger(installationId) || installationId <= 0) {
      throw new TypeError("installationId must be a positive safe integer");
    }
    const result = await auth(installationId);
    if (!result || typeof result.token !== "string" || !result.token ||
        result.token.trim() !== result.token || /[\r\n\t ]/.test(result.token)) {
      throw new TypeError("Probot returned an invalid installation token");
    }
    if (typeof result.expiresAt !== "string" ||
        !Number.isFinite(Date.parse(result.expiresAt))) {
      throw new TypeError("Probot returned an invalid installation token expiry");
    }
    return { token: result.token, expiresAt: result.expiresAt };
  };
}
