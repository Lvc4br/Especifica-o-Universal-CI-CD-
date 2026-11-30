import {
  createGitHubAppWebhookService,
  type GitHubAppWebhookServiceOptions,
  type GitHubAppWebhookService
} from "./github-app-webhook-service.js";
import {
  GitHubAppWorkerRuntime,
  type GitHubAppWorkerRuntimeHealth
} from "./github-app-worker-runtime.js";
import {
  TerminalCheckRunReconciliationRuntime,
  type TerminalCheckRunReconciliationRuntimeHealth
} from "./terminal-check-run-reconciliation-runtime.js";

export type GitHubAppServiceState = "ready" | "stopping" | "stopped" | "failed";

export interface GitHubAppServiceOptions {
  webhook: GitHubAppWebhookServiceOptions;
  /** Constructed by the host; remains stopped until startWorker() is called. */
  workerRuntime: GitHubAppWorkerRuntime;
  /** Optional, explicitly started terminal Check Run recovery runtime. */
  reconciliationRuntime?: TerminalCheckRunReconciliationRuntime;
}

export interface GitHubAppServiceHealth {
  state: GitHubAppServiceState;
  healthy: boolean;
  webhook: ReturnType<GitHubAppWebhookService["getHealth"]>;
  worker: GitHubAppWorkerRuntimeHealth;
  workerRunning: boolean;
  reconciliation?: TerminalCheckRunReconciliationRuntimeHealth;
  reconciliationRunning: boolean;
}

export interface GitHubAppService {
  /** Host-owned Node HTTP handler; this factory does not listen on a port. */
  handler: GitHubAppWebhookService["handler"];
  getHealth(): GitHubAppServiceHealth;
  /** Explicit opt-in. Webhook startup never starts the worker implicitly. */
  startWorker(): void;
  /** Explicit opt-in; reconciliation is never started by worker or webhook startup. */
  startReconciliation(): void;
  /** Stops worker, then reconciliation, then drains webhooks and shared resources. */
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

  if (options.reconciliationRuntime !== undefined &&
      (!options.reconciliationRuntime ||
       typeof options.reconciliationRuntime.start !== "function" ||
       typeof options.reconciliationRuntime.stop !== "function" ||
       typeof options.reconciliationRuntime.getHealth !== "function")) {
    throw new TypeError("A configured reconciliation runtime is required");
  }

  const webhook = await createGitHubAppWebhookService(options.webhook);
  let state: GitHubAppServiceState = "ready";
  let shutdownPromise: Promise<void> | undefined;

  const getHealth = (): GitHubAppServiceHealth => {
    const webhookHealth = webhook.getHealth();
    const workerHealth = options.workerRuntime.getHealth();
    const reconciliationHealth = options.reconciliationRuntime?.getHealth();
    return {
      state,
      healthy: state === "ready" && webhookHealth.healthy && workerHealth.state !== "failed" && reconciliationHealth?.state !== "failed",
      webhook: webhookHealth,
      worker: workerHealth,
      workerRunning: workerHealth.state === "running",
      ...(reconciliationHealth ? { reconciliation: reconciliationHealth } : {}),
      reconciliationRunning: reconciliationHealth?.state === "running"
    };
  };

  return {
    handler: webhook.handler,
    getHealth,
    startWorker(): void {
      if (state !== "ready") throw new Error("GitHub App service is not ready");
      options.workerRuntime.start();
    },
    startReconciliation(): void {
      if (state !== "ready") throw new Error("GitHub App service is not ready");
      if (!options.reconciliationRuntime) throw new Error("Terminal reconciliation is not configured");
      options.reconciliationRuntime.start();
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
          await options.reconciliationRuntime?.stop();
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
