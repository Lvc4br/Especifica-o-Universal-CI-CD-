import type { Probot } from "probot";
import { PostgresOrchestrationStore, type PgPoolLike } from "./postgres-store.js";
import type { OrchestrationStore } from "./orchestration.js";
import { ingestProbotVerifiedWebhook } from "./probot-webhook-ingress.js";

export interface GitHubAppHandlerDependencies {
  /** Inject a durable PostgreSQL-backed store to enable webhook enqueueing. */
  orchestrationStore?: OrchestrationStore;
  now?: () => Date;
}

interface ProbotPullRequestContext {
  id: string;
  payload: unknown;
  log: {
    info(data: Record<string, unknown>, message: string): void;
  };
}

/**
 * Register passive or storage-backed PR handlers.
 *
 * Probot verifies the webhook signature before invoking these handlers. When
 * a store is injected, failures are allowed to propagate so the delivery can
 * be retried; successful deliveries are atomically claimed and enqueued.
 */
export function registerGitHubAppHandlers(
  app: Probot,
  dependencies: GitHubAppHandlerDependencies = {}
): void {
  const handlePullRequest = async (rawContext: unknown): Promise<void> => {
    const context = rawContext as ProbotPullRequestContext;
    if (!context || typeof context !== "object" ||
        typeof context.id !== "string" ||
        !context.log || typeof context.log.info !== "function") {
      throw new TypeError("Probot supplied an invalid pull request context");
    }

    if (!dependencies.orchestrationStore) {
      context.log.info(
        { deliveryId: context.id },
        "Universal CI/CD observed a pull request event (ingress storage is not configured)"
      );
      return;
    }

    const result = await ingestProbotVerifiedWebhook({
      deliveryId: context.id,
      eventName: "pull_request",
      payload: context.payload
    }, {
      store: dependencies.orchestrationStore,
      now: dependencies.now
    });

    context.log.info(
      { deliveryId: context.id, result },
      "Universal CI/CD processed a verified pull request delivery"
    );
  };

  app.on("pull_request.opened", async (context) => {
    await handlePullRequest(context);
  });

  app.on("pull_request.synchronize", async (context) => {
    await handlePullRequest(context);
  });

  app.on("installation.created", async (context) => {
    context.log.info(
      { installationId: context.payload.installation.id },
      "Universal CI/CD installation created"
    );
  });
}

/** Create a Probot app entry point with host-owned dependencies injected. */
export function createGitHubApp(
  dependencies: GitHubAppHandlerDependencies
): (app: Probot) => void {
  return (app) => registerGitHubAppHandlers(app, dependencies);
}


export interface PostgresGitHubAppDependencies {
  /** Host-configured PostgreSQL pool; TLS, credentials and lifecycle stay host-owned. */
  pool: PgPoolLike;
  now?: () => Date;
}

/**
 * Compose verified Probot PR handlers with the durable PostgreSQL ingress store.
 * The host must apply the repository migrations before accepting webhook traffic.
 */
export function createPostgresGitHubApp(
  dependencies: PostgresGitHubAppDependencies
): (app: Probot) => void {
  if (!dependencies || !dependencies.pool || typeof dependencies.pool.connect !== "function") {
    throw new TypeError("A configured PostgreSQL pool is required");
  }
  return createGitHubApp({
    orchestrationStore: new PostgresOrchestrationStore(dependencies.pool),
    now: dependencies.now
  });
}
