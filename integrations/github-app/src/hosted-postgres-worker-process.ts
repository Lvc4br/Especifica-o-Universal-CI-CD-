import type { ProcessSignalSource } from "./hosted-process-signals.js";
import { runWithProcessSignals } from "./hosted-process-signals.js";
import {
  runHostedPostgresSandboxWorkerHost,
  type RunHostedPostgresSandboxWorkerHostOptions
} from "./hosted-postgres-worker-host.js";
import type { PostgresSandboxWorkerHostResult } from "./postgres-sandbox-worker-host.js";

export type RunHostedPostgresSandboxWorkerProcessOptions =
  Omit<RunHostedPostgresSandboxWorkerHostOptions, "signal"> & {
    source?: ProcessSignalSource;
  };

/**
 * Complete Node worker process lifecycle. OS termination signals are converted
 * to the one AbortSignal shared by the sandbox worker and Check Run outbox.
 * The hosted worker host waits for both loops to stop before closing PostgreSQL;
 * this wrapper removes signal listeners only after that shutdown has settled.
 */
export async function runHostedPostgresSandboxWorkerProcess(
  options: RunHostedPostgresSandboxWorkerProcessOptions
): Promise<PostgresSandboxWorkerHostResult | undefined> {
  if (!options || !options.app || !options.worker) {
    throw new TypeError("hosted worker options, Probot app and worker configuration are required");
  }
  const { source, ...workerOptions } = options;
  return runWithProcessSignals({
    ...(source ? { source } : {}),
    run: signal => runHostedPostgresSandboxWorkerHost({ ...workerOptions, signal })
  });
}
