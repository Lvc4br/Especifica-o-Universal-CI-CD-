import { ingestGitHubWebhook, type WebhookIntakeResult } from "./github-webhook-intake.js";
import { PostgresOrchestrationStore, type PgPoolLike } from "./postgres-store.js";

export type GitHubAppRuntimeState = "ready" | "stopping" | "stopped" | "failed";

export interface GitHubAppRuntimeOptions {
  pool: PgPoolLike;
  webhookSecret: string;
  now?: () => Date;
  maxBodyBytes?: number;
  /** Optional pool shutdown hook; ownership remains with the host unless supplied. */
  closePool?: () => Promise<void>;
}

export interface GitHubWebhookRequest {
  rawBody: Uint8Array;
  signature: string | undefined;
  deliveryId: string | undefined;
  eventName: string | undefined;
}

export interface GitHubAppRuntimeHealth {
  state: GitHubAppRuntimeState;
  activeWebhookRequests: number;
  healthy: boolean;
}

/**
 * Compose the verified webhook intake with the PostgreSQL orchestration store.
 *
 * This runtime has no HTTP listener and is not registered with Probot. The
 * deployment host owns request capture, secret retrieval, network limits and
 * listener lifecycle, and calls handleWebhook with the original raw bytes.
 */
export class GitHubAppRuntime {
  private readonly store: PostgresOrchestrationStore;
  private state: GitHubAppRuntimeState = "ready";
  private activeRequests = 0;
  private resolveDrain: (() => void) | undefined;
  private shutdownPromise: Promise<void> | undefined;

  constructor(private readonly options: GitHubAppRuntimeOptions) {
    if (typeof options.webhookSecret !== "string" || !options.webhookSecret.trim()) {
      throw new TypeError("webhookSecret is required");
    }
    if (options.maxBodyBytes !== undefined &&
        (!Number.isSafeInteger(options.maxBodyBytes) || options.maxBodyBytes <= 0)) {
      throw new TypeError("maxBodyBytes must be a positive safe integer");
    }
    this.store = new PostgresOrchestrationStore(options.pool);
  }

  getHealth(): GitHubAppRuntimeHealth {
    return {
      state: this.state,
      activeWebhookRequests: this.activeRequests,
      healthy: this.state === "ready"
    };
  }

  async handleWebhook(request: GitHubWebhookRequest): Promise<WebhookIntakeResult> {
    if (this.state !== "ready") {
      throw new Error(`GitHub App runtime is not accepting requests (state: ${this.state})`);
    }
    this.activeRequests += 1;
    try {
      return await ingestGitHubWebhook({
        ...request,
        secret: this.options.webhookSecret,
        store: this.store,
        now: this.options.now,
        maxBodyBytes: this.options.maxBodyBytes
      });
    } finally {
      this.activeRequests -= 1;
      if (this.isStopping() && this.activeRequests === 0) {
        this.resolveDrain?.();
        this.resolveDrain = undefined;
      }
    }
  }

  private isStopping(): boolean {
    return this.state === "stopping";
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.state = "stopping";
    this.shutdownPromise = (async () => {
      try {
        if (this.activeRequests > 0) {
          await new Promise<void>(resolve => {
            this.resolveDrain = resolve;
          });
        }
        await this.options.closePool?.();
        this.state = "stopped";
      } catch (error) {
        this.state = "failed";
        throw error;
      }
    })();
    return this.shutdownPromise;
  }
}
