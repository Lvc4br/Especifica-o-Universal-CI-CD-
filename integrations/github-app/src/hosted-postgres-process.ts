import {
  openHostedPostgresRuntime,
  type HostedPostgresRuntime,
  type OpenHostedPostgresRuntimeOptions
} from "./hosted-postgres-runtime.js";

export interface RunHostedPostgresProcessOptions<T = void> extends OpenHostedPostgresRuntimeOptions {
  /** Host-owned signal; this helper never installs process signal handlers. */
  signal: AbortSignal;
  /** Start and supervise the selected role after database readiness succeeds. */
  run(runtime: HostedPostgresRuntime, signal: AbortSignal): Promise<T>;
  /** Optional host readiness callback. It is invoked only after DB/migration checks pass. */
  onReady?(runtime: HostedPostgresRuntime): void | Promise<void>;
}

/**
 * Own the database bootstrap/run/close lifecycle for a hosted process role.
 * The process callback is not invoked until configuration, connectivity and
 * exact migration readiness have passed. The pool is closed in every exit
 * path, including callback and readiness failures. Signal registration and
 * HTTP health endpoints remain the deployment adapter's responsibility.
 */
export async function runHostedPostgresProcess<T = void>(
  options: RunHostedPostgresProcessOptions<T>
): Promise<T | undefined> {
  if (!options || !options.signal || typeof options.signal.aborted !== "boolean" ||
      typeof options.run !== "function") {
    throw new TypeError("A host AbortSignal and process runner are required");
  }
  if (options.signal.aborted) return undefined;

  const runtime = await openHostedPostgresRuntime(options);
  try {
    if (options.signal.aborted) return undefined;
    await options.onReady?.(runtime);
    if (options.signal.aborted) return undefined;
    return await options.run(runtime, options.signal);
  } finally {
    await runtime.close();
  }
}
