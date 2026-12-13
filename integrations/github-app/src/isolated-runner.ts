import {
  verifyExecutionGrant,
  type ExecutionCapability,
  type ExecutionGrantBinding,
  type ExecutionGrantClaims,
  type VerifyExecutionGrantOptions
} from "./execution-grant.js";

export interface RunnerResourceLimits {
  timeoutSeconds: number;
  memoryLimitMb: number;
  cpuLimit: number;
}

export interface IsolatedRunnerRequest extends ExecutionGrantBinding {
  policySha256: string;
  allowedCapabilities: readonly ExecutionCapability[];
  resources: Readonly<RunnerResourceLimits>;
}

export interface IsolatedRunnerCapabilityOutput {
  capability: ExecutionCapability;
  exitCode: number;
  /** Untrusted, bounded guest output. Never treat it as a validated diagnostic or artifact. */
  stdout: string;
  stderr: string;
}

export interface IsolatedRunnerResult {
  exitCode: number;
  startedAt: string;
  completedAt: string;
  /** Bounded raw output retained for a trusted host-side parser; guest output is always untrusted. */
  capabilityOutputs?: readonly IsolatedRunnerCapabilityOutput[];
  /** Provider-defined opaque identifier; never include credentials or workspace paths. */
  executionId: string;
}

export interface IsolatedRunnerHandle {
  wait(): Promise<IsolatedRunnerResult>;
  terminate(reason: "cancelled" | "timeout" | "lease-lost"): Promise<void>;
  dispose(): Promise<void>;
}

/**
 * Adapter boundary for a real ephemeral VM/container provider.
 *
 * Implementations MUST checkout only request.headSha, enforce the resource
 * limits, expose only request.allowedCapabilities, keep control-plane/worker
 * credentials outside the repository process, and make terminate() wait for
 * the workload to stop. This interface itself does not provide isolation.
 */
export interface IsolatedRunnerProvider {
  start(request: Readonly<IsolatedRunnerRequest>, signal: AbortSignal): Promise<IsolatedRunnerHandle>;
}

export interface RunIsolatedWorkerJobOptions {
  grantToken: string;
  grantVerification: Omit<VerifyExecutionGrantOptions, "expected">;
  expected: ExecutionGrantBinding & {
    policySha256: string;
    allowedCapabilities: readonly ExecutionCapability[];
  };
  provider: IsolatedRunnerProvider;
  resources: RunnerResourceLimits;
  signal?: AbortSignal;
}

export type IsolatedRunnerOutcome =
  | { status: "completed"; grant: ExecutionGrantClaims; result: IsolatedRunnerResult }
  | { status: "cancelled"; grant: ExecutionGrantClaims }
  | { status: "timed-out"; grant: ExecutionGrantClaims };

const MAX_TIMEOUT_SECONDS = 2 * 60 * 60;
const MAX_MEMORY_LIMIT_MB = 32 * 1024;
const MAX_CPU_LIMIT = 32;
const RUNNER_START_TIMEOUT_MS = 120_000;

/**
 * Verifies the signed grant before asking a provider to create an ephemeral
 * runner. The bearer grant is never forwarded to the provider or job process.
 */
export async function runIsolatedWorkerJob(
  options: RunIsolatedWorkerJobOptions
): Promise<IsolatedRunnerOutcome> {
  validateOptions(options);
  const verification = await verifyExecutionGrant(options.grantToken, {
    ...options.grantVerification,
    expected: options.expected
  });
  if (!verification.valid) {
    throw new Error("Execution grant rejected: " + verification.issues.join("; "));
  }

  const grant = verification.claims;
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener("abort", onAbort, { once: true });

  if (controller.signal.aborted) {
    options.signal?.removeEventListener("abort", onAbort);
    return { status: "cancelled", grant };
  }

  const request: Readonly<IsolatedRunnerRequest> = Object.freeze({
    workerId: grant.workerId,
    jobId: grant.jobId,
    repository: grant.repository,
    pullRequestNumber: grant.pullRequestNumber,
    headSha: grant.headSha,
    leaseGeneration: grant.leaseGeneration,
    policySha256: grant.policySha256,
    allowedCapabilities: Object.freeze([...grant.allowedCapabilities]),
    resources: Object.freeze({ ...options.resources })
  });

  let handle: IsolatedRunnerHandle | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let startTimeout: ReturnType<typeof setTimeout> | undefined;
  let abortListener: (() => void) | undefined;
  let termination: Promise<void> | undefined;
  try {
    const startupAbort = new Promise<{ kind: "cancelled" | "start-timeout" }>(resolve => {
      abortListener = () => resolve({ kind: "cancelled" });
      if (controller.signal.aborted) abortListener();
      else controller.signal.addEventListener("abort", abortListener, { once: true });
    });
    const startupTimeout = new Promise<{ kind: "start-timeout" }>(resolve => {
      startTimeout = setTimeout(() => {
        resolve({ kind: "start-timeout" });
        controller.abort();
      }, RUNNER_START_TIMEOUT_MS);
    });
    const starting = options.provider.start(request, controller.signal).then(
      value => ({ kind: "started" as const, value })
    );
    const startup = await Promise.race([starting, startupAbort, startupTimeout]);
    if (startup.kind !== "started") {
      // A provider should honor AbortSignal. If it returns a handle late,
      // still terminate and dispose it rather than orphaning the VM/container.
      void starting.then(async late => {
        if (late.kind === "started" && late.value &&
            typeof late.value.terminate === "function" &&
            typeof late.value.dispose === "function") {
          try { await late.value.terminate(startup.kind === "start-timeout" ? "timeout" : "cancelled"); }
          finally { await late.value.dispose(); }
        }
      }).catch(() => undefined);
      return startup.kind === "cancelled"
        ? { status: "cancelled", grant }
        : { status: "timed-out", grant };
    }
    handle = startup.value;
    if (startTimeout) clearTimeout(startTimeout);
    if (abortListener) controller.signal.removeEventListener("abort", abortListener);
    abortListener = undefined;
    if (!handle || typeof handle.wait !== "function" ||
        typeof handle.terminate !== "function" || typeof handle.dispose !== "function") {
      throw new TypeError("runner provider returned an invalid handle");
    }

    const stop = (reason: "cancelled" | "timeout" | "lease-lost") => {
      if (!termination) termination = handle!.terminate(reason);
      return termination;
    };
    const aborted = new Promise<{ kind: "cancelled" }>(resolve => {
      abortListener = () => {
        void stop("cancelled").then(() => resolve({ kind: "cancelled" }), () => resolve({ kind: "cancelled" }));
      };
      if (controller.signal.aborted) abortListener();
      else controller.signal.addEventListener("abort", abortListener, { once: true });
    });
    const timedOut = new Promise<{ kind: "timeout" }>(resolve => {
      timeout = setTimeout(() => {
        void stop("timeout").then(() => resolve({ kind: "timeout" }), () => resolve({ kind: "timeout" }));
      }, options.resources.timeoutSeconds * 1000);
    });
    const completed = handle.wait().then(result => ({ kind: "completed" as const, result }));

    const outcome = await Promise.race([completed, aborted, timedOut]);
    if (outcome.kind === "cancelled") return { status: "cancelled", grant };
    if (outcome.kind === "timeout") return { status: "timed-out", grant };
    return { status: "completed", grant, result: validateResult(outcome.result, grant.allowedCapabilities) };
  } finally {
    if (timeout) clearTimeout(timeout);
    if (startTimeout) clearTimeout(startTimeout);
    if (abortListener) controller.signal.removeEventListener("abort", abortListener);
    options.signal?.removeEventListener("abort", onAbort);
    if (handle) {
      if (controller.signal.aborted && !termination) {
        termination = handle.terminate("cancelled");
      }
      try {
        if (termination) await termination;
      } finally {
        await handle.dispose();
      }
    }
  }
}


function validateOptions(options: RunIsolatedWorkerJobOptions): void {
  if (!options || typeof options !== "object") throw new TypeError("runner options are required");
  if (typeof options.grantToken !== "string" || !options.grantToken) throw new TypeError("grantToken is required");
  if (!options.expected || !options.provider || typeof options.provider.start !== "function") {
    throw new TypeError("expected grant binding and runner provider are required");
  }
  if (!options.grantVerification || typeof options.grantVerification.resolvePublicKey !== "function") {
    throw new TypeError("grant public-key resolver is required");
  }
  if (options.signal !== undefined && typeof options.signal.aborted !== "boolean") {
    throw new TypeError("signal must be an AbortSignal");
  }
  const { timeoutSeconds, memoryLimitMb, cpuLimit } = options.resources ?? {} as RunnerResourceLimits;
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > MAX_TIMEOUT_SECONDS) {
    throw new RangeError("timeoutSeconds must be between 1 and 7200");
  }
  if (!Number.isSafeInteger(memoryLimitMb) || memoryLimitMb < 128 || memoryLimitMb > MAX_MEMORY_LIMIT_MB) {
    throw new RangeError("memoryLimitMb must be between 128 and 32768");
  }
  if (!Number.isFinite(cpuLimit) || cpuLimit <= 0 || cpuLimit > MAX_CPU_LIMIT) {
    throw new RangeError("cpuLimit must be greater than 0 and at most 32");
  }
}

const MAX_CAPABILITY_OUTPUT_BYTES = 16 * 1024 * 1024;
const MAX_CAPABILITY_OUTPUT_STREAM_BYTES = 8 * 1024 * 1024;

function validateResult(
  result: IsolatedRunnerResult,
  allowedCapabilities: readonly ExecutionCapability[]
): IsolatedRunnerResult {
  if (!result || typeof result !== "object" || Array.isArray(result) ||
      Object.keys(result).some(key => !["exitCode", "startedAt", "completedAt", "executionId", "capabilityOutputs"].includes(key)) ||
      !Number.isSafeInteger(result.exitCode) || result.exitCode < 0 || result.exitCode > 255 ||
      typeof result.executionId !== "string" || !/^[a-zA-Z0-9._:-]{1,128}$/.test(result.executionId) ||
      typeof result.startedAt !== "string" || !Number.isFinite(Date.parse(result.startedAt)) ||
      typeof result.completedAt !== "string" || !Number.isFinite(Date.parse(result.completedAt)) ||
      Date.parse(result.completedAt) < Date.parse(result.startedAt)) {
    throw new TypeError("runner provider returned an invalid execution result");
  }

  if (result.capabilityOutputs !== undefined) {
    if (!Array.isArray(result.capabilityOutputs) ||
        result.capabilityOutputs.length > allowedCapabilities.length ||
        result.capabilityOutputs.length > 5) {
      throw new TypeError("runner provider returned an invalid capability output collection");
    }
    const seen = new Set<ExecutionCapability>();
    let aggregateBytes = 0;
    for (const output of result.capabilityOutputs) {
      if (!output || typeof output !== "object" || Array.isArray(output) ||
          Object.keys(output).some(key => !["capability", "exitCode", "stdout", "stderr"].includes(key)) ||
          !allowedCapabilities.includes(output.capability) || seen.has(output.capability) ||
          !Number.isSafeInteger(output.exitCode) || output.exitCode < 0 || output.exitCode > 255 ||
          typeof output.stdout !== "string" || typeof output.stderr !== "string") {
        throw new TypeError("runner provider returned a malformed or unauthorized capability output");
      }
      seen.add(output.capability);
      const stdoutBytes = Buffer.byteLength(output.stdout, "utf8");
      const stderrBytes = Buffer.byteLength(output.stderr, "utf8");
      if (stdoutBytes > MAX_CAPABILITY_OUTPUT_STREAM_BYTES ||
          stderrBytes > MAX_CAPABILITY_OUTPUT_STREAM_BYTES) {
        throw new TypeError("runner capability output stream exceeds the 8 MiB limit");
      }
      aggregateBytes += stdoutBytes + stderrBytes;
      if (aggregateBytes > MAX_CAPABILITY_OUTPUT_BYTES) {
        throw new TypeError("runner capability output exceeds the 16 MiB aggregate limit");
      }
    }
  }
  return result;
}
