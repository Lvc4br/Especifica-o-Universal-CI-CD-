import type { Probot } from "probot";
import type { OpenHostedPostgresRuntimeOptions, HostedPostgresRuntime } from "./hosted-postgres-runtime.js";
import type { ProcessSignalSource } from "./hosted-process-signals.js";
import { runWithProcessSignals } from "./hosted-process-signals.js";
import { runHostedProbotWebhookProcess } from "./hosted-probot-webhook-process.js";
import {
  runHostedProbotHttpServer,
  type HostedProbotHttpServerAddress
} from "./hosted-probot-http-server.js";

export type RunHostedProbotWebhookHttpProcessOptions =
  Omit<OpenHostedPostgresRuntimeOptions, "role"> & {
    app: Probot;
    source?: ProcessSignalSource;
    host?: string;
    port?: number;
    webhooksPath?: string;
    healthPath?: string;
    readinessPath?: string;
    onReady?(runtime: HostedPostgresRuntime): void | Promise<void>;
    onListening?(address: HostedProbotHttpServerAddress): void;
  };

/**
 * Complete Node webhook process lifecycle:
 * OS signals -> PostgreSQL/migration readiness -> Probot handler registration
 * -> HTTP listener -> graceful listener close -> PostgreSQL pool close.
 *
 * The first SIGINT/SIGTERM aborts the listener. The HTTP server promise settles
 * only after server.close has drained connections, so the enclosing webhook
 * process cannot close the database pool before HTTP shutdown completes.
 */
export async function runHostedProbotWebhookHttpProcess(
  options: RunHostedProbotWebhookHttpProcessOptions
): Promise<HostedProbotHttpServerAddress | undefined> {
  if (!options || !options.app || typeof options.app.getNodeMiddleware !== "function") {
    throw new TypeError("a configured Probot app is required");
  }

  const {
    app, source, host, port, webhooksPath, healthPath, readinessPath,
    onReady, onListening, env, Pool, poolOptions, migrationsDirectory
  } = options;

  return runWithProcessSignals({
    ...(source ? { source } : {}),
    run: signal => runHostedProbotWebhookProcess({
      env,
      Pool,
      ...(poolOptions ? { poolOptions } : {}),
      ...(migrationsDirectory ? { migrationsDirectory } : {}),
      app,
      signal,
      ...(onReady ? { onReady } : {}),
      run: async (_runtime, shutdownSignal) => runHostedProbotHttpServer({
        app,
        signal: shutdownSignal,
        ...(host !== undefined ? { host } : {}),
        ...(port !== undefined ? { port } : {}),
        ...(webhooksPath !== undefined ? { webhooksPath } : {}),
        ...(healthPath !== undefined ? { healthPath } : {}),
        ...(readinessPath !== undefined ? { readinessPath } : {}),
        ...(onListening ? { onListening } : {})
      })
    })
  });
}
