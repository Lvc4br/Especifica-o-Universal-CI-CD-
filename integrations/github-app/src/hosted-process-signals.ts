export type HostedProcessSignal = "SIGINT" | "SIGTERM";

export interface ProcessSignalSource {
  on(event: HostedProcessSignal, listener: () => void): unknown;
  removeListener(event: HostedProcessSignal, listener: () => void): unknown;
}

export interface RunWithProcessSignalsOptions<T> {
  /** Run the hosted role and resolve only after its graceful shutdown completes. */
  run(signal: AbortSignal): Promise<T>;
  /** Injectable signal source for tests and non-Node hosts. Defaults to Node's process. */
  source?: ProcessSignalSource;
}

/**
 * Convert OS termination signals into one shared AbortSignal.
 *
 * The helper never calls process.exit(): the role owns graceful shutdown and
 * must stop accepting work, drain/abort active work, and settle its run()
 * promise before this function removes listeners and returns.
 */
export async function runWithProcessSignals<T>(
  options: RunWithProcessSignalsOptions<T>
): Promise<T> {
  if (!options || typeof options.run !== "function") {
    throw new TypeError("a hosted process runner is required");
  }

  const source = options.source ?? process;
  if (!source || typeof source.on !== "function" ||
      typeof source.removeListener !== "function") {
    throw new TypeError("a process signal source with on/removeListener is required");
  }

  const controller = new AbortController();
  const onSignal = (signal: HostedProcessSignal): void => {
    if (!controller.signal.aborted) {
      controller.abort(new Error(`Received ${signal}`));
    }
  };
  const onSigint = (): void => onSignal("SIGINT");
  const onSigterm = (): void => onSignal("SIGTERM");

  source.on("SIGINT", onSigint);
  try {
    source.on("SIGTERM", onSigterm);
  } catch (error) {
    source.removeListener("SIGINT", onSigint);
    throw error;
  }

  try {
    // Defer role startup by one microtask so a signal already queued by the host
    // can abort the controller before the role begins claiming work.
    return await Promise.resolve().then(() => options.run(controller.signal));
  } finally {
    // Attempt both removals even if a custom source throws on one of them.
    try {
      source.removeListener("SIGINT", onSigint);
    } finally {
      source.removeListener("SIGTERM", onSigterm);
    }
  }
}
