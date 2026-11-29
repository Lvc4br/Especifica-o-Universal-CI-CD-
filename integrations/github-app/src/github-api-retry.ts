export interface GitHubApiRetryOptions {
  /** Total attempts, including the first request. Defaults to 3. */
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

interface RetryableGitHubError {
  status?: unknown;
  code?: unknown;
  response?: { headers?: Record<string, unknown> };
  headers?: Record<string, unknown>;
}

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const RETRYABLE_NETWORK_CODES = new Set([
  "ECONNRESET",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET"
]);

/**
 * Bounded retry for idempotent GitHub API operations only.
 * Callers must not wrap Check Run creation (POST): a lost response can hide
 * a successful remote create and a blind retry could create duplicates.
 */
export async function withGitHubApiRetry<T>(
  operation: () => Promise<T>,
  options: GitHubApiRetryOptions = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 250;
  const maxDelayMs = options.maxDelayMs ?? 5_000;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((milliseconds: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));

  if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
    throw new TypeError("maxAttempts must be an integer between 1 and 10");
  }
  if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0 ||
      !Number.isFinite(maxDelayMs) || maxDelayMs < 0) {
    throw new TypeError("retry delays must be non-negative finite numbers");
  }

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= maxAttempts || !isRetryableGitHubError(error)) throw error;
      const retryAfter = retryDelayFromHeaders(error, now());
      const exponential = Math.min(maxDelayMs, baseDelayMs * (2 ** (attempt - 1)));
      if (retryAfter !== undefined && retryAfter > maxDelayMs) throw error;
      const delay = retryAfter ?? exponential;
      await sleep(delay);
    }
  }
}

function isRetryableGitHubError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as RetryableGitHubError;
  const status = typeof candidate.status === "number" ? candidate.status : undefined;
  if (status !== undefined && RETRYABLE_STATUSES.has(status)) return true;
  if (status === 403) {
    const headers = headersOf(candidate);
    return header(headers, "retry-after") !== undefined ||
      header(headers, "x-ratelimit-remaining") === "0";
  }
  return typeof candidate.code === "string" &&
    RETRYABLE_NETWORK_CODES.has(candidate.code);
}

function retryDelayFromHeaders(error: unknown, now: number): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const headers = headersOf(error as RetryableGitHubError);
  const retryAfter = header(headers, "retry-after");
  if (retryAfter !== undefined) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }
  const reset = header(headers, "x-ratelimit-reset");
  if (reset !== undefined) {
    const epochSeconds = Number(reset);
    if (Number.isFinite(epochSeconds)) return Math.max(0, epochSeconds * 1_000 - now);
  }
  return undefined;
}

function headersOf(error: RetryableGitHubError): Record<string, unknown> {
  return error.response?.headers ?? error.headers ?? {};
}

function header(headers: Record<string, unknown>, name: string): string | undefined {
  const key = Object.keys(headers).find((candidate) => candidate.toLowerCase() === name);
  const value = key ? headers[key] : undefined;
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}
