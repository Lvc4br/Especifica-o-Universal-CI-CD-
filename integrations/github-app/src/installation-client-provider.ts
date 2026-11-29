/**
 * Minimal host contract for retrieving an installation-scoped Octokit client.
 * Probot's getInstallationOctokit can be supplied directly as the factory.
 */
export interface InstallationOctokitFactory<TClient> {
  getInstallationOctokit(installationId: number): Promise<TClient>;
}

/**
 * Returns only the installation-scoped API client, never the token itself.
 * Token creation, refresh, and caching remain owned by Probot/Octokit.
 */
export class InstallationClientProvider<TClient> {
  constructor(private readonly factory: InstallationOctokitFactory<TClient>) {}

  async forInstallation(installationId: number): Promise<TClient> {
    if (!Number.isSafeInteger(installationId) || installationId <= 0) {
      throw new TypeError("installationId must be a positive safe integer");
    }
    return this.factory.getInstallationOctokit(installationId);
  }
}
