import type { CheckRunTransport, RemoteCheckRun } from "./check-run-publisher.js";
import type { CheckRunAnnotation, CheckRunLifecyclePayload } from "./check-run-lifecycle.js";
import type { PendingCheckRunPayload } from "./check-runs.js";
import { withGitHubApiRetry, type GitHubApiRetryOptions } from "./github-api-retry.js";

interface GitHubCheckRunAnnotationRecord {
  path?: unknown;
  start_line?: unknown;
  end_line?: unknown;
  start_column?: unknown;
  end_column?: unknown;
  annotation_level?: unknown;
  title?: unknown;
  message?: unknown;
}
interface GitHubCheckRunRecord {
  id?: unknown;
  name?: unknown;
  head_sha?: unknown;
  external_id?: unknown;
  status?: unknown;
  conclusion?: unknown;
  completed_at?: unknown;
  output?: { title?: unknown; summary?: unknown; annotations?: unknown } | null;
}
export interface GitHubResponse<T> { data: T; }
export interface GitHubChecksApi {
  rest: {
    checks: {
      listForRef(input: { owner: string; repo: string; ref: string; per_page: 100; page: number }):
        Promise<GitHubResponse<{ check_runs: GitHubCheckRunRecord[] }>>;
      create(input: { owner: string; repo: string; name: string; head_sha: string; status: "queued"; external_id: string }):
        Promise<GitHubResponse<GitHubCheckRunRecord>>;
      get(input: { owner: string; repo: string; check_run_id: number }):
        Promise<GitHubResponse<GitHubCheckRunRecord>>;
      listAnnotations(input: {
        owner: string; repo: string; check_run_id: number; per_page: 100; page: number;
      }): Promise<GitHubResponse<GitHubCheckRunAnnotationRecord[]>>;
      update(input: {
        owner: string; repo: string; check_run_id: number;
        status: CheckRunLifecyclePayload["status"];
        conclusion?: CheckRunLifecyclePayload["conclusion"];
        completed_at?: string;
        output: CheckRunLifecyclePayload["output"];
      }): Promise<GitHubResponse<GitHubCheckRunRecord>>;
    };
  };
}

/**
 * Octokit-compatible transport. The host injects the authenticated client.
 * Idempotent list/get/update calls use bounded retries; create is deliberately
 * never retried because a lost POST response can conceal a successful create.
 */
export class GitHubCheckRunHttpTransport implements CheckRunTransport {
  constructor(
    private readonly client: GitHubChecksApi,
    private readonly retryOptions: GitHubApiRetryOptions = {}
  ) {}

  async findByExternalId(input: {
    repository: string; headSha: string; name: string; externalId: string;
  }): Promise<RemoteCheckRun | undefined> {
    const { owner, repo } = splitRepository(input.repository);
    let match: RemoteCheckRun | undefined;
    for (let page = 1; page <= 1_000; page += 1) {
      const response = await withGitHubApiRetry(
        () => this.client.rest.checks.listForRef({
          owner, repo, ref: input.headSha, per_page: 100, page
        }),
        this.retryOptions
      );
      for (const item of response.data.check_runs) {
        if (
          item.name === input.name &&
          item.external_id === input.externalId &&
          typeof item.head_sha === "string" &&
          item.head_sha.toLowerCase() === input.headSha.toLowerCase()
        ) {
          // external_id is the idempotency key for recovering an ambiguous
          // create. Multiple exact matches mean remote state is ambiguous;
          // never select one arbitrarily or create another Check Run.
          if (match) {
            throw new Error("Multiple GitHub Check Runs share the same publication correlation");
          }
          match = toRemoteCheckRun(item);
        }
      }
      if (response.data.check_runs.length < 100) return match;
    }
    throw new Error("GitHub Check Run pagination exceeded the 1000-page safety limit");
  }

  async create(input: {
    repository: string; payload: PendingCheckRunPayload;
  }): Promise<RemoteCheckRun> {
    const { owner, repo } = splitRepository(input.repository);
    // Do not retry this POST; publisher recovery by external_id handles ambiguity.
    const response = await this.client.rest.checks.create({
      owner, repo,
      name: input.payload.name,
      head_sha: input.payload.head_sha,
      status: input.payload.status,
      external_id: input.payload.external_id
    });
    return toRemoteCheckRun(response.data);
  }

  async getById(input: { repository: string; checkRunId: number }): Promise<RemoteCheckRun> {
    assertCheckRunId(input.checkRunId);
    const { owner, repo } = splitRepository(input.repository);
    const response = await withGitHubApiRetry(
      () => this.client.rest.checks.get({ owner, repo, check_run_id: input.checkRunId }),
      this.retryOptions
    );
    const remote = toRemoteCheckRun(response.data);
    return this.withAnnotations(input.repository, input.checkRunId, remote);
  }

  async update(input: {
    repository: string; checkRunId: number; payload: CheckRunLifecyclePayload;
  }): Promise<RemoteCheckRun> {
    assertCheckRunId(input.checkRunId);
    const { owner, repo } = splitRepository(input.repository);
    const response = await withGitHubApiRetry(
      () => this.client.rest.checks.update({
        owner, repo,
        check_run_id: input.checkRunId,
        status: input.payload.status,
        ...(input.payload.conclusion ? { conclusion: input.payload.conclusion } : {}),
        ...(input.payload.completed_at ? { completed_at: input.payload.completed_at } : {}),
        output: input.payload.output
      }),
      this.retryOptions
    );
    const remote = toRemoteCheckRun(response.data);
    return this.withAnnotations(input.repository, input.checkRunId, remote);
  }

  private async withAnnotations(
    repository: string,
    checkRunId: number,
    remote: RemoteCheckRun
  ): Promise<RemoteCheckRun> {
    const { owner, repo } = splitRepository(repository);
    const annotations: CheckRunAnnotation[] = [];
    for (let page = 1; page <= 1_000; page += 1) {
      const response = await withGitHubApiRetry(
        () => this.client.rest.checks.listAnnotations({
          owner, repo, check_run_id: checkRunId, per_page: 100, page
        }),
        this.retryOptions
      );
      const parsed = parseCheckRunAnnotations(response.data);
      if (!parsed) throw new TypeError("GitHub returned malformed Check Run annotations");
      if (parsed.length > 100) {
        throw new TypeError("GitHub returned more Check Run annotations than the page limit");
      }
      // Some Octokit/API response shapes include annotations on the Check Run
      // itself while the dedicated list endpoint can legitimately return an
      // empty page (for example, when the run has no separately indexed rows).
      // Preserve the embedded representation rather than erasing it.
      if (page === 1 && parsed.length === 0) return remote;
      annotations.push(...parsed);
      if (annotations.length > 10_000) {
        throw new TypeError("GitHub returned more Check Run annotations than the safety limit");
      }
      if (response.data.length < 100) {
        return { ...remote, output: { ...remote.output, annotations } };
      }
    }
    throw new Error("GitHub Check Run annotation pagination exceeded the 1000-page safety limit");
  }
}

function splitRepository(repository: string): { owner: string; repo: string } {
  const parts = repository.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1] ||
      parts.some((part) => part.trim() !== part || !part.trim())) {
    throw new TypeError("repository must use the owner/repository format");
  }
  return { owner: parts[0], repo: parts[1] };
}

function assertCheckRunId(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new TypeError("checkRunId must be a positive safe integer");
  }
}

function toRemoteCheckRun(value: GitHubCheckRunRecord): RemoteCheckRun {
  if (
    typeof value.id !== "number" || !Number.isSafeInteger(value.id) ||
    typeof value.name !== "string" || typeof value.head_sha !== "string" ||
    typeof value.external_id !== "string" ||
    (value.status !== "queued" && value.status !== "in_progress" && value.status !== "completed")
  ) throw new TypeError("GitHub returned a malformed Check Run response");

  const output = value.output;
  const lifecycle: CheckRunLifecyclePayload = {
    status: value.status,
    ...(value.status === "completed" ? { conclusion: assertConclusion(value.conclusion) } : {}),
    ...(typeof value.completed_at === "string" ? { completed_at: value.completed_at } : {}),
    output: {
      title: typeof output?.title === "string" ? output.title : "Universal CI/CD",
      summary: typeof output?.summary === "string" ? output.summary : "",
      ...(parseCheckRunAnnotations(output?.annotations) === undefined
        ? {}
        : { annotations: parseCheckRunAnnotations(output?.annotations)! })
    }
  };
  return {
    id: value.id, name: value.name, head_sha: value.head_sha,
    external_id: value.external_id, ...lifecycle
  };
}

function parseCheckRunAnnotations(value: unknown): CheckRunAnnotation[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value) || value.length > 100) {
    throw new TypeError("GitHub returned malformed Check Run annotations");
  }
  return value.map((item): CheckRunAnnotation => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new TypeError("GitHub returned a malformed Check Run annotation");
    }
    const annotation = item as Record<string, unknown>;
    const hasStartColumn = annotation.start_column !== undefined;
    const hasEndColumn = annotation.end_column !== undefined;
    if (typeof annotation.path !== "string" ||
        !Number.isSafeInteger(annotation.start_line) || Number(annotation.start_line) < 1 ||
        !Number.isSafeInteger(annotation.end_line) || Number(annotation.end_line) < Number(annotation.start_line) ||
        (hasStartColumn !== hasEndColumn) ||
        (hasStartColumn && (!Number.isSafeInteger(annotation.start_column) || Number(annotation.start_column) < 1 ||
          !Number.isSafeInteger(annotation.end_column) || Number(annotation.end_column) < Number(annotation.start_column))) ||
        (annotation.annotation_level !== "notice" && annotation.annotation_level !== "warning" &&
          annotation.annotation_level !== "failure") ||
        typeof annotation.title !== "string" || typeof annotation.message !== "string") {
      throw new TypeError("GitHub returned a malformed Check Run annotation");
    }
    return {
      path: annotation.path,
      start_line: Number(annotation.start_line),
      end_line: Number(annotation.end_line),
      ...(hasStartColumn ? {
        start_column: Number(annotation.start_column),
        end_column: Number(annotation.end_column)
      } : {}),
      annotation_level: annotation.annotation_level,
      title: annotation.title,
      message: annotation.message
    };
  });
}

function assertConclusion(value: unknown): NonNullable<CheckRunLifecyclePayload["conclusion"]> {
  const allowed = [
    "success", "failure", "cancelled", "neutral", "skipped", "stale", "timed_out", "action_required"
  ] as const;
  if (typeof value !== "string" || !allowed.includes(value as (typeof allowed)[number])) {
    throw new TypeError("GitHub returned an invalid completed Check Run conclusion");
  }
  return value as (typeof allowed)[number];
}
