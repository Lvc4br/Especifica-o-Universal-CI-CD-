import type { PgPoolLike } from "./postgres-store.js";
import {
  GitHubAppRuntime,
  type GitHubAppRuntimeHealth
} from "./github-app-runtime.js";
import { createGitHubWebhookNodeHandler } from "./github-webhook-node-handler.js";

export interface GitHubAppWebhookServiceOptions {
  pool: PgPoolLike;
  /** Retrieve from a secret manager; the returned value is kept only in runtime memory. */
  getWebhookSecret: () => Promise<string>;
  maxBodyBytes?: number;
  closePool?: () => Promise<void>;
}

export interface GitHubAppWebhookService {
  /** Mount this callback in a host-owned Node HTTP server; no listener is created here. */
  handler: ReturnType<typeof createGitHubWebhookNodeHandler>;
  getHealth(): GitHubAppRuntimeHealth;
  shutdown(): Promise<void>;
}

/**
 * Compose PostgreSQL-backed webhook intake, runtime lifecycle and bounded raw
 * HTTP handling. This factory never starts a server, creates a GitHub client,
 * mints installation tokens, publishes Check Runs or executes repository code.
 */
export async function createGitHubAppWebhookService(
  options: GitHubAppWebhookServiceOptions
): Promise<GitHubAppWebhookService> {
  if (!options || typeof options !== "object" ||
      !options.pool || typeof options.pool.connect !== "function") {
    throw new TypeError("A PostgreSQL-compatible pool is required");
  }
  if (typeof options.getWebhookSecret !== "function") {
    throw new TypeError("A webhook secret provider is required");
  }
  const maxBodyBytes = options.maxBodyBytes ?? 1_048_576;
  if (!Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1 || maxBodyBytes > 10 * 1024 * 1024) {
    throw new TypeError("maxBodyBytes must be between 1 byte and 10 MB");
  }

  const webhookSecret = await options.getWebhookSecret();
  if (typeof webhookSecret !== "string" || !webhookSecret.trim()) {
    throw new TypeError("Webhook secret provider returned an empty secret");
  }

  const runtime = new GitHubAppRuntime({
    pool: options.pool,
    webhookSecret,
    maxBodyBytes,
    ...(options.closePool ? { closePool: options.closePool } : {})
  });
  const handler = createGitHubWebhookNodeHandler(runtime, { maxBodyBytes });
  return {
    handler,
    getHealth: () => runtime.getHealth(),
    shutdown: () => runtime.shutdown()
  };
}
