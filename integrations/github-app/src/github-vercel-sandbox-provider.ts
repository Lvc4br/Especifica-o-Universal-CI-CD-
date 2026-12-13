import type { InstallationTokenAccess } from "./installation-checks-api.js";
import type { GitHubApiFetch } from "./github-trusted-source-resolver.js";
import { GitHubTrustedSourceResolver } from "./github-trusted-source-resolver.js";
import { VercelSandboxProvider } from "./vercel-sandbox-provider.js";
import type { VercelSandboxProviderOptions } from "./vercel-sandbox-provider.js";
import { createVercelSandboxApprovedExecutor } from "./vercel-sandbox-approved-executor.js";
import type { VercelSandboxApprovedExecutorOptions } from "./vercel-sandbox-approved-executor.js";

const DEFAULT_MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const DEFAULT_MAX_SOURCE_FILE_BYTES = 10 * 1024 * 1024;

/**
 * Production-oriented composition of the GitHub App's trusted source reader,
 * the fixed image-owned capability executor, and the Vercel Sandbox provider.
 * The concrete SDK adapter and installation credentials remain host-supplied.
 */
export interface GitHubVercelSandboxProviderOptions
  extends Omit<VercelSandboxProviderOptions, "resolveSourceFiles" | "executeApprovedCapabilities"> {
  /** Optional trusted override; otherwise the fixed image-owned runner is composed automatically. */
  executeApprovedCapabilities?: VercelSandboxProviderOptions["executeApprovedCapabilities"];
  /** Configuration for the default fixed-path runner; never accepts a PR-controlled executable. */
  approvedExecutor?: VercelSandboxApprovedExecutorOptions;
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
    executeApprovedCapabilities,
    approvedExecutor,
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

  if (providerOptions.workspacePath && approvedExecutor?.workspacePath &&
      providerOptions.workspacePath !== approvedExecutor.workspacePath) {
    throw new TypeError("sandbox provider and approved executor workspace paths must match");
  }
  const workspacePath = providerOptions.workspacePath ?? approvedExecutor?.workspacePath;
  const defaultExecutor = createVercelSandboxApprovedExecutor({
    ...approvedExecutor,
    ...(workspacePath ? { workspacePath } : {})
  });
  return new VercelSandboxProvider({
    ...providerOptions,
    ...(workspacePath ? { workspacePath } : {}),
    executeApprovedCapabilities: executeApprovedCapabilities ?? defaultExecutor,
    resolveSourceFiles: (request, signal) => sourceResolver.resolveSourceFiles(request, signal)
  });
}
