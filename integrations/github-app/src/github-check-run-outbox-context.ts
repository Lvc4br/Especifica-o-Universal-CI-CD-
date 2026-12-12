import type { InstallationTokenAccess } from "./installation-checks-api.js";
import type { CheckRunOutboxContextResolver, CheckRunOutboxRecord, CheckRunOutboxPublicationContext } from "./postgres-check-run-outbox.js";

export interface GitHubPullRequestLookupApi {
  rest: {
    pulls: {
      get(input: { owner: string; repo: string; pull_number: number }): Promise<{ data: {
        number?: unknown;
        head?: { sha?: unknown } | null;
        base?: { repo?: { id?: unknown; full_name?: unknown } | null } | null;
      } }>;
    };
    repos: {
      get(input: { owner: string; repo: string }): Promise<{ data: {
        id?: unknown;
        full_name?: unknown;
      } }>;
    };
  };
}

export type InstallationPullRequestClientFactory = (
  token: string,
  installationId: number
) => GitHubPullRequestLookupApi | Promise<GitHubPullRequestLookupApi>;

export interface GitHubCheckRunOutboxContextResolverOptions {
  tokenProvider: InstallationTokenAccess;
  /** Must resolve from trusted installation/repository linkage, never outbox payload metadata. */
  resolveInstallationId(repository: string): Promise<number | undefined>;
  createClient: InstallationPullRequestClientFactory;
  now?: () => Date;
}

/**
 * Resolves installation and repository identity from trusted host state, then
 * re-reads the PR through that installation before allowing Check Run delivery.
 */
export class GitHubCheckRunOutboxContextResolver implements CheckRunOutboxContextResolver {
  private readonly now: () => Date;

  constructor(private readonly options: GitHubCheckRunOutboxContextResolverOptions) {
    if (!options?.tokenProvider ||
        typeof options.tokenProvider.getToken !== "function" ||
        typeof options.tokenProvider.invalidate !== "function" ||
        typeof options.resolveInstallationId !== "function" ||
        typeof options.createClient !== "function") {
      throw new TypeError("token provider, installation resolver and client factory are required");
    }
    this.now = options.now ?? (() => new Date());
  }

  async resolve(record: CheckRunOutboxRecord): Promise<CheckRunOutboxPublicationContext | undefined> {
    const parts = splitRepository(record.job.repository);
    const installationId = await this.options.resolveInstallationId(record.job.repository);
    if (typeof installationId !== "number" || !Number.isSafeInteger(installationId) || installationId <= 0) return undefined;

    const token = await this.options.tokenProvider.getToken(Number(installationId));
    const client = await this.options.createClient(token, Number(installationId));
    if (!client?.rest?.pulls?.get || !client?.rest?.repos?.get) {
      throw new TypeError("installation client does not expose Pull Requests and Repositories APIs");
    }

    try {
      const [repository, pullRequest] = await Promise.all([
        client.rest.repos.get({ owner: parts.owner, repo: parts.repo }),
        client.rest.pulls.get({
          owner: parts.owner,
          repo: parts.repo,
          pull_number: record.job.pullRequestNumber
        })
      ]);
      const repositoryId = repository.data.id;
      const fullName = repository.data.full_name;
      const pull = pullRequest.data;
      const currentHeadSha = pull.head?.sha;
      if (!Number.isSafeInteger(repositoryId) || Number(repositoryId) <= 0 ||
          typeof fullName !== "string" || fullName.toLowerCase() !== record.job.repository.toLowerCase() ||
          pull.number !== record.job.pullRequestNumber ||
          typeof currentHeadSha !== "string" || !/^[a-f0-9]{40}$/i.test(currentHeadSha)) {
        return undefined;
      }
      return {
        installationId: Number(installationId),
        repositoryId: Number(repositoryId),
        currentHeadSha,
        now: this.now().toISOString()
      };
    } catch (error) {
      if (readHttpStatus(error) === 401) {
        this.options.tokenProvider.invalidate(Number(installationId));
      }
      throw error;
    }
  }
}

function splitRepository(value: string): { owner: string; repo: string } {
  if (typeof value !== "string" || value.length > 140 ||
      !/^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/.test(value)) {
    throw new TypeError("repository must use the owner/repository format");
  }
  const [owner, repo] = value.split("/");
  // Reject path-navigation segments before they reach an API client.
  if (!owner || !repo || owner === "." || owner === ".." || repo === "." || repo === ".." ||
      owner.length > 39 || repo.length > 100) {
    throw new TypeError("repository contains an invalid owner or repository segment");
  }
  return { owner, repo };
}

function readHttpStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : undefined;
}
