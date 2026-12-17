import type { Probot } from "probot";
import type { OpenHostedPostgresRuntimeOptions, HostedPostgresRuntime } from "./hosted-postgres-runtime.js";
import { runHostedPostgresProcess } from "./hosted-postgres-process.js";
import { createPostgresGitHubApp } from "./probot-runtime.js";

/**
 * The host owns Probot's HTTP server lifecycle. This callback is invoked only
 * after PostgreSQL connectivity and the complete migration ledger are ready,
 * and after the verified-webhook handlers have been registered.
 */
export interface RunHostedProbotWebhookProcessOptions<T = void>
  extends Omit<OpenHostedPostgresRuntimeOptions, "role"> {
  app: Probot;
  signal: AbortSignal;
  onReady?(runtime: HostedPostgresRuntime): void | Promise<void>;
  run(runtime: HostedPostgresRuntime, signal: AbortSignal): Promise<T>;
}

/**
 * Compose the hosted webhook API with PostgreSQL-backed ingress and explicit
 * installation/repository selection. This function does not start/listen on
 * an HTTP port: the host callback must start and supervise the configured
 * Probot server and settle only after shutdown.
 *
 * The supplied Probot instance must be configured with the same App ID,
 * private key and webhook secret validated from env by the webhook-api role.
 */
export async function runHostedProbotWebhookProcess<T = void>(
  options: RunHostedProbotWebhookProcessOptions<T>
): Promise<T | undefined> {
  if (!options || !options.app || typeof options.app.on !== "function" ||
      !options.signal || typeof options.signal.aborted !== "boolean" ||
      typeof options.run !== "function") {
    throw new TypeError("hosted Probot app, shutdown signal and HTTP process runner are required");
  }

  const { app, signal, onReady, run, env, Pool, poolOptions } = options;
  return runHostedPostgresProcess<T>({
    role: "webhook-api",
    env,
    Pool,
    ...(poolOptions ? { poolOptions } : {}),
    signal,
    run: async runtime => {
      // Registration happens only after PostgreSQL and migration readiness.
      createPostgresGitHubApp({ pool: runtime.pool })(app);
      await onReady?.(runtime);
      if (signal.aborted) return undefined as T;
      return run(runtime, signal);
    }
  });
}
