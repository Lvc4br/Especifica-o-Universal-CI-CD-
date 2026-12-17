import type { ProcessSignalSource } from "./hosted-process-signals.js";
import { runWithProcessSignals } from "./hosted-process-signals.js";
import {
  runHostedPostgresSandboxWorkerHost,
  type RunHostedPostgresSandboxWorkerHostOptions
} from "./hosted-postgres-worker-host.js";
import type { PostgresSandboxWorkerHostResult } from "./postgres-sandbox-worker-host.js";
import {
  runHostedWorkerHealthServer,
  type HostedWorkerHealthAddress
} from "./hosted-worker-health-server.js";
import type { HostedPostgresRuntime } from "./hosted-postgres-runtime.js";

export type RunHostedPostgresSandboxWorkerProcessOptions =
  Omit<RunHostedPostgresSandboxWorkerHostOptions, "signal" | "onReady"> & {
    source?: ProcessSignalSource;
    healthEnabled?: boolean;
    healthHost?: string;
    healthPort?: number;
    healthPath?: string;
    readinessPath?: string;
    shutdownTimeoutMs?: number;
    onReady?(runtime: HostedPostgresRuntime): void | Promise<void>;
    onListening?(address: HostedWorkerHealthAddress): void;
  };

/**
 * Complete Node worker process lifecycle. Optional HTTP probes are bound only
 * after database/migration readiness. On OS shutdown, readiness is withdrawn
 * and the probe listener is drained before worker/outbox loops are aborted;
 * PostgreSQL is closed only after those loops have stopped.
 */
export async function runHostedPostgresSandboxWorkerProcess(
  options: RunHostedPostgresSandboxWorkerProcessOptions
): Promise<PostgresSandboxWorkerHostResult | undefined> {
  if (!options || !options.app || !options.worker) {
    throw new TypeError("hosted worker options, Probot app and worker configuration are required");
  }
  const {
    source, healthEnabled = false, healthHost, healthPort, healthPath,
    readinessPath, shutdownTimeoutMs, onReady, onListening, ...workerOptions
  } = options;
  return runWithProcessSignals({
    ...(source ? { source } : {}),
    run: async processSignal => {
      const workerController = new AbortController();
      const healthController = new AbortController();
      let healthPromise: Promise<HostedWorkerHealthAddress | undefined> | undefined;
      let shutdownPromise: Promise<void> | undefined;

      const forwardShutdown = (): void => {
        if (shutdownPromise) return;
        healthController.abort(processSignal.reason);
        shutdownPromise = (async () => {
          // Keep the worker loops and DB alive until probes have withdrawn and
          // the health listener has drained all accepted connections.
          if (healthPromise) await healthPromise.catch(() => undefined);
          workerController.abort(processSignal.reason);
        })();
      };
      if (processSignal.aborted) forwardShutdown();
      else processSignal.addEventListener("abort", forwardShutdown, { once: true });

      try {
        const result = await runHostedPostgresSandboxWorkerHost({
          ...workerOptions,
          signal: workerController.signal,
          onReady: async runtime => {
            await onReady?.(runtime);
            if (processSignal.aborted || !healthEnabled) return;

            let resolveReady!: () => void;
            let rejectReady!: (error: unknown) => void;
            const readyPromise = new Promise<void>((resolve, reject) => {
              resolveReady = resolve;
              rejectReady = reject;
            });
            healthPromise = runHostedWorkerHealthServer({
              signal: healthController.signal,
              ...(healthHost !== undefined ? { host: healthHost } : {}),
              ...(healthPort !== undefined ? { port: healthPort } : {}),
              ...(healthPath !== undefined ? { healthPath } : {}),
              ...(readinessPath !== undefined ? { readinessPath } : {}),
              ...(shutdownTimeoutMs !== undefined ? { shutdownTimeoutMs } : {}),
              onListening: address => {
                try {
                  onListening?.(address);
                  resolveReady();
                } catch (error) {
                  rejectReady(error);
                  throw error;
                }
              }
            });
            void healthPromise.then(
              () => {
                if (processSignal.aborted) resolveReady();
                else rejectReady(new Error("worker health listener stopped before host shutdown"));
              },
              rejectReady
            );
            await readyPromise;
          }
        });
        if (shutdownPromise) await shutdownPromise;
        if (healthPromise) await healthPromise;
        return result;
      } catch (error) {
        healthController.abort(error);
        if (healthPromise) await healthPromise.catch(() => undefined);
        workerController.abort(error);
        throw error;
      } finally {
        processSignal.removeEventListener("abort", forwardShutdown);
        healthController.abort();
        if (!workerController.signal.aborted) workerController.abort();
        if (healthPromise) await healthPromise.catch(() => undefined);
      }
    }
  });
}
