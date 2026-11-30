import {
  createGitHubAppWebhookService,
  type GitHubAppWebhookServiceOptions,
  type GitHubAppWebhookService
} from "./github-app-webhook-service.js";
import {
  GitHubAppWorkerRuntime,
  type GitHubAppWorkerRuntimeHealth
} from "./github-app-worker-runtime.js";

export type GitHubAppServiceState = "ready" | "stopping" | "stopped" | "failed";

export interface GitHubAppServiceOptions {
  webhook: GitHubAppWebhookServiceOptions;
  /** Constructed by the host; remains stopped until startWorker() is called. */
  workerRuntime: GitHubAppWorkerRuntime;
}

export interface GitHubAppServiceHealth {
  state: GitHubAppServiceState;
  healthy: boolean;
  webhook: ReturnType<GitHubAppWebhookService["getHealth"]>;
  worker: GitHubAppWorkerRuntimeHealth;
  workerRunning: boolean;
}

export interface GitHubAppService {
  /** Host-owned Node HTTP handler; this factory does not listen on a port. */
  handler: GitHubAppWebhookService["handler"];
  getHealth(): GitHubAppServiceHealth;
  /** Explicit opt-in. Webhook startup never starts the worker implicitly. */
  startWorker(): void;
  /** Stops worker polling/drains its active cycle before draining webhooks. */
  shutdown(): Promise<void>;
}

/**
 * Compose webhook intake and worker lifecycle without creating a server or
 * enabling background execution implicitly. The host owns listener binding,
 * worker activation, credentials, database configuration and deployment.
 */
export async function createGitHubAppService(
  options: GitHubAppServiceOptions
): Promise<GitHubAppService> {
  if (!options || !options.workerRuntime ||
      typeof options.workerRuntime.start !== "function" ||
      typeof options.workerRuntime.stop !== "function" ||
      typeof options.workerRuntime.getHealth !== "function") {
    throw new TypeError("A configured worker runtime is required");
  }

  const webhook = await createGitHubAppWebhookService(options.webhook);
  let state: GitHubAppServiceState = "ready";
  let shutdownPromise: Promise<void> | undefined;

  const getHealth = (): GitHubAppServiceHealth => {
    const webhookHealth = webhook.getHealth();
    const workerHealth = options.workerRuntime.getHealth();
    return {
      state,
      healthy: state === "ready" && webhookHealth.healthy && workerHealth.state !== "failed",
      webhook: webhookHealth,
      worker: workerHealth,
      workerRunning: workerHealth.state === "running"
    };
  };

  return {
    handler: webhook.handler,
    getHealth,
    startWorker(): void {
      if (state !== "ready") throw new Error("GitHub App service is not ready");
      options.workerRuntime.start();
    },
    shutdown(): Promise<void> {
      if (shutdownPromise) return shutdownPromise;
      if (state === "stopped") return Promise.resolve();
      state = "stopping";
      shutdownPromise = (async () => {
        const errors: unknown[] = [];
        try {
          await options.workerRuntime.stop();
        } catch (error) {
          errors.push(error);
        }
        try {
          await webhook.shutdown();
        } catch (error) {
          errors.push(error);
        }
        if (errors.length > 0) {
          state = "failed";
          throw new AggregateError(errors, "GitHub App service shutdown failed");
        }
        state = "stopped";
      })();
      return shutdownPromise;
    }
  };
}
