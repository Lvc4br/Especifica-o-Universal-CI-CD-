import type { Probot } from "probot";

/**
 * Probot entry point.
 *
 * This first milestone deliberately observes repository events only.
 * It does not create check runs, dispatch workflows, comment on PRs,
 * or trigger deployments until the engine-to-GitHub contract and
 * permission model have been reviewed.
 */
export default (app: Probot): void => {
  app.on("pull_request.opened", async (context) => {
    context.log.info(
      {
        repository: context.payload.repository.full_name,
        pullRequest: context.payload.pull_request.number,
        headSha: context.payload.pull_request.head.sha
      },
      "Universal CI/CD received pull_request.opened"
    );
  });

  app.on("pull_request.synchronize", async (context) => {
    context.log.info(
      {
        repository: context.payload.repository.full_name,
        pullRequest: context.payload.pull_request.number,
        headSha: context.payload.pull_request.head.sha
      },
      "Universal CI/CD received pull_request.synchronize"
    );
  });

  app.on("installation.created", async (context) => {
    context.log.info(
      { installationId: context.payload.installation.id },
      "Universal CI/CD installation created"
    );
  });
};

export { GitHubCheckRunHttpTransport } from "./github-check-run-http-transport.js";

export { InstallationTokenProvider } from "./installation-token-provider.js";
export type {
  InstallationTokenGrant,
  InstallationTokenMinter,
  InstallationTokenProviderOptions
} from "./installation-token-provider.js";

export { verifyGitHubWebhook } from "./github-webhook-signature.js";
export type { VerifiedGitHubWebhook } from "./github-webhook-signature.js";

export { ingestGitHubWebhook } from "./github-webhook-intake.js";
export type { GitHubWebhookIntakeOptions, WebhookIntakeResult } from "./github-webhook-intake.js";

export { createGitHubAppInstallationTokenMinter } from "./github-app-auth-minter.js";
export type {
  GitHubAppAuthFactory,
  GitHubAppAuthFactoryOptions,
  GitHubAppAuthStrategy,
  GitHubAppInstallationAuthResult,
  GitHubAppInstallationTokenMinterOptions
} from "./github-app-auth-minter.js";

export { GitHubAppRuntime } from "./github-app-runtime.js";
export type {
  GitHubAppRuntimeHealth,
  GitHubAppRuntimeOptions,
  GitHubAppRuntimeState,
  GitHubWebhookRequest
} from "./github-app-runtime.js";

export { handleRawGitHubWebhookHttpRequest } from "./github-webhook-http-adapter.js";
export type { GitHubWebhookHttpResponse, RawGitHubWebhookHttpRequest } from "./github-webhook-http-adapter.js";

export { createGitHubWebhookNodeHandler } from "./github-webhook-node-handler.js";
export type { GitHubWebhookNodeHandlerOptions } from "./github-webhook-node-handler.js";

export { createGitHubAppWebhookService } from "./github-app-webhook-service.js";
export type { GitHubAppWebhookService, GitHubAppWebhookServiceOptions } from "./github-app-webhook-service.js";

export { createProbotInstallationTokenMinter } from "./probot-installation-token-minter.js";
export type { ProbotInstallationAuth, ProbotInstallationAuthResult } from "./probot-installation-token-minter.js";

export type { GitHubCheckRunApiClient } from "./github-check-run-http-transport.js";

export { createInstallationScopedCheckRunPublisher } from "./installation-scoped-check-run-publisher.js";
export type { InstallationScopedCheckRunPublisher, InstallationScopedCheckRunPublisherOptions } from "./installation-scoped-check-run-publisher.js";

export { PostgresCheckRunPublicationAuthorizer } from "./postgres-check-run-publication-authorizer.js";

export { GitHubAppJobWorker } from "./github-app-job-worker.js";
export type { GitHubAppJobWorkerOptions, WorkerProcessResult, WorkerExecutionOutcome, WorkerRepositoryContext, IsolatedExecutionProvider, IsolatedExecutionProviderCapabilities, WorkerRepositoryContextResolver, WorkerCheckRunPublisherFactory } from "./github-app-job-worker.js";

export { GitHubAppWorkerRuntime } from "./github-app-worker-runtime.js";
export type {
  GitHubAppWorkerRuntimeOptions,
  GitHubAppWorkerRuntimeHealth,
  GitHubAppWorkerRuntimeState
} from "./github-app-worker-runtime.js";

export { createGitHubAppService } from "./github-app-service.js";
export type {
  GitHubAppService,
  GitHubAppServiceOptions,
  GitHubAppServiceHealth,
  GitHubAppServiceState
} from "./github-app-service.js";

export { PostgresTerminalCheckRunReconciliationStore } from "./terminal-check-run-reconciliation-store.js";
export type {
  PendingTerminalCheckRunJob,
  TerminalCheckRunReconciliationStore
} from "./terminal-check-run-reconciliation-store.js";
export { TerminalCheckRunReconciler } from "./terminal-check-run-reconciler.js";
export type {
  TerminalCheckRunPublisherFactory,
  TerminalCheckRunReconcilerOptions,
  TerminalCheckRunReconciliationResult
} from "./terminal-check-run-reconciler.js";

export { TerminalCheckRunReconciliationRuntime } from "./terminal-check-run-reconciliation-runtime.js";
export type {
  TerminalCheckRunReconciliationRuntimeOptions,
  TerminalCheckRunReconciliationRuntimeHealth,
  TerminalCheckRunReconciliationRuntimeState
} from "./terminal-check-run-reconciliation-runtime.js";

export { createGitHubAppHttpHost } from "./github-app-http-host.js";
export type {
  GitHubAppHttpHost,
  GitHubAppHttpHostState,
  GitHubAppHttpHostHealth,
  GitHubAppHttpListenOptions
} from "./github-app-http-host.js";
