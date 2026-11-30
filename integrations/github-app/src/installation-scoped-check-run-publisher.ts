import type { InstallationTokenProvider } from "./installation-token-provider.js";
import type {
  CheckRunPublicationAuthorizer,
  CheckRunPublicationStore,
  PublishCheckRunInput,
  RemoteCheckRun
} from "./check-run-publisher.js";
import { CheckRunPublisher } from "./check-run-publisher.js";
import {
  GitHubCheckRunHttpTransport,
  type GitHubCheckRunApiClient
} from "./github-check-run-http-transport.js";
import type { GitHubApiRetryOptions } from "./github-api-retry.js";

export interface InstallationScopedCheckRunPublisherOptions {
  installationId: number;
  tokenProvider: Pick<InstallationTokenProvider, "getToken" | "invalidate">;
  createClient: (installationToken: string) => GitHubCheckRunApiClient;
  store: CheckRunPublicationStore;
  authorizer: CheckRunPublicationAuthorizer;
  retryOptions?: GitHubApiRetryOptions;
}

export interface InstallationScopedCheckRunPublisher {
  publish(input: PublishCheckRunInput): Promise<RemoteCheckRun>;
}

function isUnauthorized(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { status?: unknown; response?: { status?: unknown } };
  return candidate.status === 401 || candidate.response?.status === 401;
}

/**
 * Creates a publisher scoped to one GitHub App installation. A fresh
 * installation token is resolved for each publish operation. Only an explicit
 * HTTP 401 triggers one token invalidation/rebuild attempt; network errors and
 * ambiguous Check Run POST failures are never retried here.
 */
export function createInstallationScopedCheckRunPublisher(
  options: InstallationScopedCheckRunPublisherOptions
): InstallationScopedCheckRunPublisher {
  if (!options || typeof options !== "object" ||
      !Number.isSafeInteger(options.installationId) || options.installationId <= 0) {
    throw new TypeError("installationId must be a positive safe integer");
  }
  if (!options.tokenProvider ||
      typeof options.tokenProvider.getToken !== "function" ||
      typeof options.tokenProvider.invalidate !== "function") {
    throw new TypeError("installation token provider is required");
  }
  if (typeof options.createClient !== "function") {
    throw new TypeError("authenticated Checks API client factory is required");
  }
  if (!options.store || typeof options.store.withPublicationLock !== "function" ||
      typeof options.store.getCheckRunId !== "function" ||
      typeof options.store.saveCheckRunId !== "function") {
    throw new TypeError("Check Run publication store is required");
  }
  if (!options.authorizer || typeof options.authorizer.canPublish !== "function") {
    throw new TypeError("Check Run publication authorizer is required");
  }

  return {
    async publish(input: PublishCheckRunInput): Promise<RemoteCheckRun> {
      if (input.installationId !== options.installationId) {
        throw new Error("Publish request belongs to a different GitHub App installation");
      }
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const token = await options.tokenProvider.getToken(options.installationId);
        const client = options.createClient(token);
        const transport = new GitHubCheckRunHttpTransport(client, options.retryOptions);
        const publisher = new CheckRunPublisher(transport, options.store, options.authorizer);
        try {
          return await publisher.publish(input);
        } catch (error) {
          if (attempt === 0 && isUnauthorized(error)) {
            options.tokenProvider.invalidate(options.installationId);
            continue;
          }
          throw error;
        }
      }
      throw new Error("Installation-scoped Check Run publication exhausted its authentication retry");
    }
  };
}
