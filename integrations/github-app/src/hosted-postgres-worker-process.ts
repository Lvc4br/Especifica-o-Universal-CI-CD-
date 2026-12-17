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
    healthHost?: string;
    healthPort?: number;
    healthPath?: string;
    readinessPath?: string;
    onReady?(runtime: HostedPostgresRuntime): void | Promise<void>;
    onListening?(address: HostedWorkerHealthAddress): void;
  };

/**
 * Complete Node worker process lifecycle, including OS signals and optional
 * HTTP liveness/readiness probes. The health listener is bound only after
 * PostgreSQL connectivity and migration readiness succeed, and is drained
 * before the hosted worker closes its shared database pool.
 */
export async function runHostedPostgresSandboxWorkerProcess(
  options: RunHostedPostgresSandboxWorkerProcessOptions
): Promise<PostgresSandboxWorkerHostResult | undefined> {
  if (!options || !options.app || !options.worker) {
    throw new TypeError("hosted worker options, Probot app and worker configuration are required");
  }
  const {
    source, healthHost, healthPort, healthPath, readinessPath,
    onReady, onListening, ...workerOptions
  } = options;
  return runWithProcessSignals({
    ...(source ? { source } : {}),
    run: async processSignal => {
      const controller = new AbortController();
      const forwardShutdown = (): void => controller.abort(processSignal.reason);
      if (processSignal.aborted) forwardShutdown();
      else processSignal.addEventListener("abort", forwardShutdown, { once: true });

      let healthPromise: Promise<HostedWorkerHealthAddress | undefined> | undefined;
      try {
        const workerPromise = runHostedPostgresSandboxWorkerHost({
          ...workerOptions,
          signal: controller.signal,
          onReady: async runtime => {
            await onReady?.(runtime);
            if (controller.signal.aborted) return;

            let resolveReady!: () => void;
            let rejectReady!: (error: unknown) => void;
            const readyPromise = new Promise<void>((resolve, reject) => {
              resolveReady = resolve;
              rejectReady = reject;
            });
            healthPromise = runHostedWorkerHealthServer({
              signal: controller.signal,
              ...(healthHost !== undefined ? { host: healthHost } : {}),
              ...(healthPort !== undefined ? { port: healthPort } : {}),
              ...(healthPath !== undefined ? { healthPath } : {}),
              ...(readinessPath !== undefined ? { readinessPath } : {}),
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
                if (!controller.signal.aborted) {
                  rejectReady(new Error("worker health listener stopped before host shutdown"));
                }
              },
              rejectReady
            );
            await readyPromise;
          }
        });
        const result = await workerPromise;
        if (healthPromise) await healthPromise;
        return result;
      } catch (error) {
        if (!controller.signal.aborted) controller.abort(error);
        if (healthPromise) await healthPromise.catch(() => undefined);
        throw error;
      } finally {
        processSignal.removeEventListener("abort", forwardShutdown);
        if (!controller.signal.aborted) controller.abort();
      }
    }
  });
}
