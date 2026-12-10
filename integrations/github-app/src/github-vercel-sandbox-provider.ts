import type { InstallationTokenAccess } from "./installation-checks-api.js";
import type { GitHubApiFetch } from "./github-trusted-source-resolver.js";
import { GitHubTrustedSourceResolver } from "./github-trusted-source-resolver.js";
import { VercelSandboxProvider } from "./vercel-sandbox-provider.js";
import type { VercelSandboxProviderOptions } from "./vercel-sandbox-provider.js";

const DEFAULT_MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const DEFAULT_MAX_SOURCE_FILE_BYTES = 10 * 1024 * 1024;

/**
 * Production-oriented composition of the GitHub App's trusted source reader
 * with the Vercel Sandbox provider. The approved capability executor and
 * concrete SDK adapter remain explicit operator-supplied dependencies.
 */
export interface GitHubVercelSandboxProviderOptions
  extends Omit<VercelSandboxProviderOptions, "resolveSourceFiles"> {
  installationId: number;
  tokenProvider: InstallationTokenAccess;
  githubFetch?: GitHubApiFetch;
  maxSourceFileBytes?: number;
  sourceConcurrency?: number;
}

export function createGitHubVercelSandboxProvider(
  options: GitHubVercelSandboxProviderOptions
): VercelSandboxProvider {
  if (!options || typeof options !== "object") {
    throw new TypeError("GitHub Vercel Sandbox provider options are required");
  }
  const {
    installationId,
    tokenProvider,
    githubFetch,
    maxSourceFileBytes,
    sourceConcurrency,
    ...providerOptions
  } = options;
  const maxSourceBytes = providerOptions.maxSourceBytes ?? DEFAULT_MAX_SOURCE_BYTES;
  const maxFileBytes = maxSourceFileBytes ?? Math.min(DEFAULT_MAX_SOURCE_FILE_BYTES, maxSourceBytes);

  const sourceResolver = new GitHubTrustedSourceResolver({
    installationId,
    tokenProvider,
    fetch: githubFetch,
    maxFiles: providerOptions.maxSourceFiles,
    maxTotalBytes: maxSourceBytes,
    maxFileBytes,
    concurrency: sourceConcurrency
  });

  return new VercelSandboxProvider({
    ...providerOptions,
    resolveSourceFiles: (request, signal) => sourceResolver.resolveSourceFiles(request, signal)
  });
}
