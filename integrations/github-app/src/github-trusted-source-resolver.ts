import { createHash } from "node:crypto";
import type { InstallationTokenAccess } from "./installation-checks-api.js";
import type { IsolatedRunnerRequest } from "./isolated-runner.js";
import type { VercelSandboxFile } from "./vercel-sandbox-provider.js";

export type GitHubApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface GitHubTrustedSourceResolverOptions {
  /** Installation that is authorized to read the target repository. */
  installationId: number;
  tokenProvider: InstallationTokenAccess;
  fetch?: GitHubApiFetch;
  maxFiles?: number;
  maxTotalBytes?: number;
  maxFileBytes?: number;
  concurrency?: number;
}

interface GitTreeEntry {
  path?: unknown;
  mode?: unknown;
  type?: unknown;
  sha?: unknown;
  size?: unknown;
}

interface GitHubBlob {
  sha?: unknown;
  size?: unknown;
  encoding?: unknown;
  content?: unknown;
}

const DEFAULT_MAX_FILES = 2_000;
const DEFAULT_MAX_TOTAL_BYTES = 25 * 1024 * 1024;
const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_CONCURRENCY = 4;
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const API_VERSION = "2022-11-28";

/**
 * Reads an exact PR head using the GitHub App installation token, without
 * cloning or executing repository-controlled code. Symlinks, submodules,
 * truncated trees, unsafe paths, and over-limit blobs fail closed.
 */
export class GitHubTrustedSourceResolver {
  private readonly fetcher: GitHubApiFetch;
  private readonly maxFiles: number;
  private readonly maxTotalBytes: number;
  private readonly maxFileBytes: number;
  private readonly concurrency: number;

  constructor(private readonly options: GitHubTrustedSourceResolverOptions) {
    if (!options || !Number.isSafeInteger(options.installationId) || options.installationId <= 0) {
      throw new TypeError("a positive GitHub App installationId is required");
    }
    if (!options.tokenProvider ||
        typeof options.tokenProvider.getToken !== "function" ||
        typeof options.tokenProvider.invalidate !== "function") {
      throw new TypeError("an installation token provider is required");
    }
    this.fetcher = options.fetch ?? globalThis.fetch;
    if (typeof this.fetcher !== "function") throw new TypeError("a Fetch API implementation is required");

    this.maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
    this.maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    if (!Number.isSafeInteger(this.maxFiles) || this.maxFiles < 1 || this.maxFiles > DEFAULT_MAX_FILES ||
        !Number.isSafeInteger(this.maxTotalBytes) || this.maxTotalBytes < 1 || this.maxTotalBytes > DEFAULT_MAX_TOTAL_BYTES ||
        !Number.isSafeInteger(this.maxFileBytes) || this.maxFileBytes < 1 || this.maxFileBytes > this.maxTotalBytes ||
        !Number.isSafeInteger(this.concurrency) || this.concurrency < 1 || this.concurrency > 8) {
      throw new RangeError("GitHub source limits exceed the supported safe bounds");
    }
  }

  async resolveSourceFiles(
    request: Readonly<IsolatedRunnerRequest>,
    signal: AbortSignal
  ): Promise<readonly VercelSandboxFile[]> {
    validateRequest(request);
    if (!signal || typeof signal.aborted !== "boolean") throw new TypeError("an AbortSignal is required");
    if (signal.aborted) throw new Error("trusted source checkout cancelled");

    const [owner, repositoryName] = request.repository.split("/");
    const repoPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repositoryName)}`;
    const token = await this.options.tokenProvider.getToken(this.options.installationId);
    if (signal.aborted) throw new Error("trusted source checkout cancelled");

    const api = async (path: string, maxBytes = MAX_JSON_BYTES, requestSignal = signal): Promise<Record<string, unknown>> => {
      const response = await this.fetcher("https://api.github.com" + path, {
        method: "GET",
        headers: {
          accept: "application/vnd.github+json",
          authorization: "Bearer " + token,
          "x-github-api-version": API_VERSION
        },
        redirect: "error",
        cache: "no-store",
        credentials: "omit",
        signal: requestSignal
      });
      if (response.status === 401) this.options.tokenProvider.invalidate(this.options.installationId);
      if (!response.ok) throw new Error(`GitHub source API request failed with HTTP ${response.status}`);
      const contentType = response.headers.get("content-type") ?? "";
      if (!contentType.toLowerCase().includes("application/json")) {
        throw new TypeError("GitHub source API returned a non-JSON response");
      }
      return parseJsonRecord(await readBoundedText(response, maxBytes));
    };

    const assertCurrentHead = async (): Promise<string> => {
      const pullRequest = await api(`${repoPath}/pulls/${request.pullRequestNumber}`, 64 * 1024);
      const head = pullRequest.head;
      if (pullRequest.state !== "open" || !isRecord(head) || typeof head.sha !== "string" ||
          head.sha.toLowerCase() !== request.headSha.toLowerCase()) {
        throw new Error("pull request is closed or its head changed; exact-SHA checkout refused");
      }
      if (!isRecord(head.repo) || typeof head.repo.full_name !== "string" ||
          !/^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/.test(head.repo.full_name)) {
        throw new Error("pull request head repository is unavailable; exact-SHA checkout refused");
      }
      const [headOwner, headRepositoryName] = head.repo.full_name.split("/");
      return `/repos/${encodeURIComponent(headOwner)}/${encodeURIComponent(headRepositoryName)}`;
    };

    const sourceRepoPath = await assertCurrentHead();
    const commit = await api(`${sourceRepoPath}/git/commits/${request.headSha}`, 256 * 1024);
    if (typeof commit.sha !== "string" || commit.sha.toLowerCase() !== request.headSha.toLowerCase()) {
      throw new Error("GitHub commit response does not match the authorized head SHA");
    }
    if (!isRecord(commit.tree) || typeof commit.tree.sha !== "string" || !isSha(commit.tree.sha)) {
      throw new TypeError("GitHub commit response did not contain a valid tree SHA");
    }
    const tree = await api(`${sourceRepoPath}/git/trees/${commit.tree.sha}?recursive=1`);
    if (typeof tree.sha !== "string" || tree.sha.toLowerCase() !== commit.tree.sha.toLowerCase()) {
      throw new Error("GitHub tree response does not match the authorized commit tree");
    }
    if (tree.truncated !== false) throw new Error("GitHub returned a truncated or unverified source tree; checkout refused");
    if (!Array.isArray(tree.tree)) throw new TypeError("GitHub tree response is malformed");

    const files = selectBlobEntries(tree.tree as GitTreeEntry[], {
      maxFiles: this.maxFiles,
      maxTotalBytes: this.maxTotalBytes,
      maxFileBytes: this.maxFileBytes
    });
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) controller.abort();

    const resolved = new Array<VercelSandboxFile>(files.length);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (true) {
        if (controller.signal.aborted) throw new Error("trusted source checkout cancelled");
        const index = cursor++;
        if (index >= files.length) return;
        const entry = files[index];
        const blob = await api(`${sourceRepoPath}/git/blobs/${entry.sha}`,
          Math.min(MAX_JSON_BYTES, Math.ceil(entry.size * 4 / 3) + 8192),
          controller.signal);
        resolved[index] = {
          path: entry.path,
          content: decodeAndVerifyBlob(blob as GitHubBlob, entry)
        };
      }
    };

    try {
      await Promise.all(Array.from(
        { length: Math.min(this.concurrency, files.length) },
        () => worker()
      ));
      if (controller.signal.aborted) throw new Error("trusted source checkout cancelled");
      // A second head check closes the window where a PR was updated while blobs were being read.
      const finalSourceRepoPath = await assertCurrentHead();
      if (finalSourceRepoPath !== sourceRepoPath) {
        throw new Error("pull request head repository changed during checkout");
      }
      return Object.freeze(resolved);
    } catch (error) {
      controller.abort();
      throw error;
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }
}

interface SelectedBlob {
  path: string;
  sha: string;
  size: number;
}

function selectBlobEntries(
  entries: GitTreeEntry[],
  limits: { maxFiles: number; maxTotalBytes: number; maxFileBytes: number }
): SelectedBlob[] {
  const files: SelectedBlob[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;

  for (const entry of entries) {
    if (!isRecord(entry) || typeof entry.path !== "string" ||
        typeof entry.mode !== "string" || typeof entry.type !== "string") {
      throw new TypeError("GitHub tree contains a malformed entry");
    }
    const path = validateGitPath(entry.path);
    if (entry.type === "tree" && entry.mode === "040000") continue;
    if (entry.mode === "120000" || entry.mode === "160000" || entry.type === "commit") {
      throw new Error("repository contains a symlink or submodule; checkout refused");
    }
    if (entry.type !== "blob" || (entry.mode !== "100644" && entry.mode !== "100755")) {
      throw new Error("repository contains an unsupported Git tree entry; checkout refused");
    }
    if (!isSha(entry.sha) || !Number.isSafeInteger(entry.size) || Number(entry.size) < 0 ||
        Number(entry.size) > limits.maxFileBytes) {
      throw new RangeError("repository file metadata exceeds safe checkout limits");
    }
    const collisionKey = path.toLowerCase();
    if (seen.has(collisionKey)) throw new Error("repository contains duplicate or case-colliding paths");
    seen.add(collisionKey);
    if (files.length >= limits.maxFiles) throw new RangeError("repository file count exceeds safe checkout limits");
    totalBytes += Number(entry.size);
    if (!Number.isSafeInteger(totalBytes) || totalBytes > limits.maxTotalBytes) {
      throw new RangeError("repository source size exceeds safe checkout limits");
    }
    files.push({ path, sha: entry.sha, size: Number(entry.size) });
  }

  return files.sort((a, b) => a.path.localeCompare(b.path, "en"));
}

function validateGitPath(value: string): string {
  if (!value || value.length > 1024 || value.startsWith("/") ||
      value.includes("\\") || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new TypeError("repository contains an unsafe source path");
  }
  const parts = value.split("/");
  if (parts.some(part => !part || part === "." || part === ".." ||
      /^[a-zA-Z]:/.test(part) || part.toLowerCase() === ".git")) {
    throw new TypeError("repository contains an unsafe source path");
  }
  return parts.join("/");
}

function decodeAndVerifyBlob(blob: GitHubBlob, expected: SelectedBlob): Uint8Array {
  if (!isRecord(blob) || blob.sha !== expected.sha ||
      blob.size !== expected.size || blob.encoding !== "base64" ||
      typeof blob.content !== "string") {
    throw new TypeError("GitHub blob metadata does not match the authorized tree");
  }
  const compact = blob.content.replace(/\s+/g, "");
  if (compact.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(compact)) {
    throw new TypeError("GitHub blob returned invalid base64 content");
  }
  const bytes = Buffer.from(compact, "base64");
  if (bytes.byteLength !== expected.size || bytes.toString("base64") !== compact) {
    throw new TypeError("GitHub blob content length or encoding is inconsistent");
  }
  const gitObjectSha = createHash("sha1")
    .update(`blob ${bytes.byteLength}\0`)
    .update(bytes)
    .digest("hex");
  if (gitObjectSha !== expected.sha) throw new Error("GitHub blob content failed Git object integrity verification");
  return bytes;
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const declared = response.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
    throw new RangeError("GitHub source API response exceeds its size limit");
  }
  if (!response.body) throw new TypeError("GitHub source API response body is missing");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new RangeError("GitHub source API response exceeds its size limit");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function parseJsonRecord(value: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new TypeError("GitHub source API returned malformed JSON");
  }
  if (!isRecord(parsed)) throw new TypeError("GitHub source API JSON root must be an object");
  return parsed;
}

function validateRequest(request: Readonly<IsolatedRunnerRequest>): void {
  if (!request || typeof request !== "object") throw new TypeError("trusted source request is required");
  if (typeof request.repository !== "string" ||
      !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(request.repository)) {
    throw new TypeError("repository must be in owner/name format");
  }
  if (!Number.isSafeInteger(request.pullRequestNumber) || request.pullRequestNumber < 1) {
    throw new TypeError("pullRequestNumber must be a positive safe integer");
  }
  if (!isSha(request.headSha)) throw new TypeError("headSha must be a full 40-character Git SHA");
}

function isSha(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{40}$/i.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
