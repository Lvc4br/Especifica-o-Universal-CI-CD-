import type { Probot } from "probot";
import type { CheckRunPublicationAuthorizer } from "./check-run-publisher.js";
import { CheckRunPublisher } from "./check-run-publisher.js";
import { PostgresCheckRunPublicationStore } from "./check-run-publication-store.js";
import { GitHubCheckRunHttpTransport } from "./github-check-run-http-transport.js";
import type { GitHubApiRetryOptions } from "./github-api-retry.js";
import type { PgPoolLike } from "./postgres-store.js";
import { InstallationClientProvider } from "./installation-client-provider.js";

export interface InstallationCheckRunPublisherDependencies {
  app: Probot;
  pool: PgPoolLike;
  authorizer: CheckRunPublicationAuthorizer;
  retryOptions?: GitHubApiRetryOptions;
}

/**
 * Creates a publisher bound to the installation-scoped Octokit client.
 * Probot/Octokit own app JWT signing, installation token refresh, and caching.
 * This factory never reads private keys or exposes installation tokens.
 */
export class InstallationCheckRunPublisherFactory {
  private readonly clients: InstallationClientProvider<Awaited<ReturnType<Probot["getInstallationOctokit"]>>>;
  private readonly store: PostgresCheckRunPublicationStore;

  constructor(private readonly dependencies: InstallationCheckRunPublisherDependencies) {
    this.clients = new InstallationClientProvider({
      getInstallationOctokit: installationId =>
        dependencies.app.getInstallationOctokit(installationId)
    });
    this.store = new PostgresCheckRunPublicationStore(dependencies.pool);
  }

  async forInstallation(installationId: number): Promise<CheckRunPublisher> {
    const client = await this.clients.forInstallation(installationId);
    const transport = new GitHubCheckRunHttpTransport(
      client as unknown as ConstructorParameters<typeof GitHubCheckRunHttpTransport>[0],
      this.dependencies.retryOptions
    );
    return new CheckRunPublisher(
      transport,
      this.store,
      this.dependencies.authorizer
    );
  }
}

export function createInstallationCheckRunPublisherFactory(
  dependencies: InstallationCheckRunPublisherDependencies
): InstallationCheckRunPublisherFactory {
  return new InstallationCheckRunPublisherFactory(dependencies);
}
