import type { Probot } from "probot";
import { PostgresOrchestrationStore, type PgPoolLike } from "./postgres-store.js";
import type { OrchestrationStore } from "./orchestration.js";
import { ingestProbotVerifiedWebhook } from "./probot-webhook-ingress.js";
import { PostgresInstallationRepositoryStore } from "./postgres-installation-repository-store.js";

export interface InstallationRepositoryRegistry {
  activate(link: { installationId: number; repositoryId: number; repositoryFullName: string; updatedAt: string }): Promise<void>;
  deactivate(installationId: number, repositoryIds?: readonly number[], updatedAt?: string): Promise<void>;
  isActive(link: { installationId: number; repositoryId: number; repositoryFullName: string }): Promise<boolean>;
}

export interface GitHubAppHandlerDependencies {
  /** Inject a durable PostgreSQL-backed store to enable webhook enqueueing. */
  orchestrationStore?: OrchestrationStore;
  /** Maintains explicit repository selection from installation lifecycle webhooks only. */
  installationRepositoryStore?: InstallationRepositoryRegistry;
  now?: () => Date;
}

interface ProbotPullRequestContext {
  id: string;
  payload: unknown;
  log: {
    info(data: Record<string, unknown>, message: string): void;
  };
}

interface InstallationWebhookPayload {
  installation?: { id?: unknown };
  repository?: { id?: unknown; full_name?: unknown };
  repositories?: Array<{ id?: unknown; full_name?: unknown }>;
  repositories_added?: Array<{ id?: unknown; full_name?: unknown }>;
  repositories_removed?: Array<{ id?: unknown; full_name?: unknown }>;
}

/**
 * Register passive or storage-backed PR handlers.
 *
 * Probot verifies the webhook signature before invoking these handlers. When
 * a store is injected, failures are allowed to propagate so the delivery can
 * be retried; successful deliveries are atomically claimed and enqueued.
 * Repository authorization is maintained only by installation lifecycle
 * events, never inferred or reactivated from a pull-request delivery. This
 * prevents delayed PR webhooks from undoing an explicit repository removal.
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

    if (dependencies.installationRepositoryStore) {
      const payload = context.payload as {
        installation?: { id?: unknown };
        repository?: { id?: unknown; full_name?: unknown };
      };
      const installationId = payload?.installation?.id;
      const repositoryId = payload?.repository?.id;
      const repositoryFullName = payload?.repository?.full_name;
      if (typeof installationId !== "number" || !Number.isSafeInteger(installationId) || installationId <= 0 ||
          typeof repositoryId !== "number" || !Number.isSafeInteger(repositoryId) || repositoryId <= 0 ||
          typeof repositoryFullName !== "string" || !isValidRepositoryFullName(repositoryFullName)) {
        throw new TypeError("Probot pull request event has an invalid installation/repository identity");
      }
      const authorized = await dependencies.installationRepositoryStore.isActive({
        installationId: Number(installationId),
        repositoryId: Number(repositoryId),
        repositoryFullName
      });
      if (!authorized) {
        context.log.info(
          { deliveryId: context.id, installationId, repositoryId },
          "Universal CI/CD ignored a pull request from a repository not actively selected for this installation"
        );
        return;
      }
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
    if (dependencies.installationRepositoryStore) {
      await recordInstallationRepositories(context.payload, dependencies.installationRepositoryStore,
        (dependencies.now ?? (() => new Date()))(), "created");
    }
    context.log.info(
      { installationId: context.payload.installation.id },
      "Universal CI/CD installation created"
    );
  });

  app.on("installation.deleted", async (context) => {
    if (dependencies.installationRepositoryStore) {
      const payload = context.payload as InstallationWebhookPayload;
      const installationId = payload?.installation?.id;
      if (typeof installationId !== "number" || !Number.isSafeInteger(installationId) || installationId <= 0) {
        throw new TypeError("Probot installation.deleted payload has an invalid installation ID");
      }
      await dependencies.installationRepositoryStore.deactivate(
        installationId, undefined, (dependencies.now ?? (() => new Date()))().toISOString()
      );
    }
  });

  app.on("installation.suspend", async (context) => {
    if (dependencies.installationRepositoryStore) {
      const payload = context.payload as InstallationWebhookPayload;
      const installationId = payload?.installation?.id;
      if (typeof installationId !== "number" || !Number.isSafeInteger(installationId) || installationId <= 0) {
        throw new TypeError("Probot installation.suspend payload has an invalid installation ID");
      }
      await dependencies.installationRepositoryStore.deactivate(
        installationId, undefined, (dependencies.now ?? (() => new Date()))().toISOString()
      );
    }
  });

  app.on("installation.unsuspend", async (context) => {
    // Never infer repository authorization from an unsuspend delivery. A
    // trusted repository selection must be reconciled before processing resumes.
    context.log.info(
      { installationId: context.payload.installation.id },
      "Universal CI/CD installation unsuspended; repository selection requires reconciliation"
    );
  });

  app.on("installation_repositories.added", async (context) => {
    if (dependencies.installationRepositoryStore) {
      await recordInstallationRepositories(context.payload, dependencies.installationRepositoryStore,
        (dependencies.now ?? (() => new Date()))(), "added");
    }
  });

  app.on("installation_repositories.removed", async (context) => {
    if (dependencies.installationRepositoryStore) {
      await recordInstallationRepositories(context.payload, dependencies.installationRepositoryStore,
        (dependencies.now ?? (() => new Date()))(), "removed");
    }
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
    installationRepositoryStore: new PostgresInstallationRepositoryStore(dependencies.pool),
    now: dependencies.now
  });
}

async function recordInstallationRepositories(
  raw: unknown,
  store: InstallationRepositoryRegistry,
  now: Date,
  action: "created" | "added" | "removed"
): Promise<void> {
  const payload = raw as InstallationWebhookPayload;
  const installationId = payload?.installation?.id;
  if (typeof installationId !== "number" || !Number.isSafeInteger(installationId) || installationId <= 0 ||
      !(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("verified installation webhook has an invalid installation identity");
  }
  const repositories = action === "created" ? (payload.repositories ?? []) :
    action === "added" ? payload.repositories_added : payload.repositories_removed;
  if (!Array.isArray(repositories) || repositories.length > 500) {
    throw new TypeError("verified installation webhook repository list is malformed");
  }
  const links = repositories.map(repository => {
    if (typeof repository?.id !== "number" || !Number.isSafeInteger(repository.id) || repository.id <= 0 ||
        typeof repository?.full_name !== "string" ||
        !isValidRepositoryFullName(repository.full_name)) {
      throw new TypeError("verified installation webhook contains malformed repository metadata");
    }
    return {
      repositoryId: Number(repository.id),
      repositoryFullName: repository.full_name
    };
  });
  if (action === "added" || action === "created") {
    for (const link of links) {
      await store.activate({
        installationId: Number(installationId),
        ...link,
        updatedAt: now.toISOString()
      });
    }
  } else {
    await store.deactivate(Number(installationId), links.map(link => link.repositoryId), now.toISOString());
  }
}


function isValidRepositoryFullName(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 140) return false;
  const parts = value.split("/");
  if (parts.length !== 2) return false;
  const owner = parts[0] ?? "";
  const repository = parts[1] ?? "";
  return owner.length >= 1 && owner.length <= 39 &&
    /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner) &&
    repository.length >= 1 && repository.length <= 100 &&
    repository !== "." && repository !== ".." &&
    /^[A-Za-z0-9_.-]+$/.test(repository);
}
