import type {
  GitHubChecksApi,
  GitHubResponse
} from "./github-check-run-http-transport.js";

export interface InstallationTokenAccess {
  getToken(installationId: number): Promise<string>;
  invalidate(installationId: number): void;
}

export type InstallationChecksClientFactory = (
  token: string,
  installationId: number
) => GitHubChecksApi | Promise<GitHubChecksApi>;

export interface InstallationChecksApiOptions {
  installationId: number;
  tokenProvider: InstallationTokenAccess;
  createClient: InstallationChecksClientFactory;
}

/**
 * A Checks API client facade that obtains a short-lived token for every call.
 *
 * The injected factory must bind the Octokit client to the requested
 * installation, use bounded network timeouts, and never log the token.
 * A 401 invalidates the cached token; the failed request is surfaced rather
 * than replayed (in particular, create POST is never repeated here).
 */
export function createInstallationChecksApi(
  options: InstallationChecksApiOptions
): GitHubChecksApi {
  assertInstallationId(options.installationId);

  const invoke = async <T>(
    operation: (client: GitHubChecksApi) => Promise<GitHubResponse<T>>
  ): Promise<GitHubResponse<T>> => {
    const token = await options.tokenProvider.getToken(options.installationId);
    const client = await options.createClient(token, options.installationId);
    if (!client?.rest?.checks) {
      throw new TypeError("Installation client factory returned an invalid Checks API client");
    }
    try {
      return await operation(client);
    } catch (error) {
      if (readHttpStatus(error) === 401) {
        options.tokenProvider.invalidate(options.installationId);
      }
      throw error;
    }
  };

  return {
    rest: {
      checks: {
        listForRef: (input) => invoke((client) => client.rest.checks.listForRef(input)),
        create: (input) => invoke((client) => client.rest.checks.create(input)),
        get: (input) => invoke((client) => client.rest.checks.get(input)),
        listAnnotations: (input) => invoke((client) => client.rest.checks.listAnnotations(input)),
        update: (input) => invoke((client) => client.rest.checks.update(input))
      }
    }
  };
}

function assertInstallationId(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError("installationId must be a positive safe integer");
  }
}

function readHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}
