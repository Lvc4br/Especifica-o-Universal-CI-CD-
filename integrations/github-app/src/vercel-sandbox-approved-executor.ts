import {
  EXECUTION_CAPABILITIES,
  type ExecutionCapability
} from "./execution-grant.js";
import type { IsolatedRunnerRequest, IsolatedRunnerResult } from "./isolated-runner.js";
import type { VercelSandboxSession } from "./vercel-sandbox-provider.js";

const DEFAULT_RUNNER_PATH = "/opt/uci/bin/uci-runner";
const DEFAULT_WORKSPACE_PATH = "/vercel/sandbox/workspace";
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024;

export interface VercelSandboxApprovedExecutorOptions {
  /** Immutable executable baked into the trusted, digest-pinned runner image. */
  runnerPath?: string;
  /** Must match the provider's workspacePath. */
  workspacePath?: string;
  /** Maximum combined stdout/stderr bytes retained per capability. */
  maxOutputBytes?: number;
  /** Injectable epoch clock for deterministic timeout tests. */
  now?: () => number;
}

/**
 * Creates a capability executor that invokes one fixed image-owned entrypoint.
 * It never accepts command strings, shell fragments, environment variables or
 * executable paths from the PR workspace.
 */
export function createVercelSandboxApprovedExecutor(
  options: VercelSandboxApprovedExecutorOptions = {}
): (input: {
  sandbox: VercelSandboxSession;
  request: Readonly<IsolatedRunnerRequest>;
  signal: AbortSignal;
}) => Promise<Omit<IsolatedRunnerResult, "executionId">> {
  const runnerPath = options.runnerPath ?? DEFAULT_RUNNER_PATH;
  const workspacePath = options.workspacePath ?? DEFAULT_WORKSPACE_PATH;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const now = options.now ?? Date.now;

  validateAbsolutePosixPath(runnerPath, "runnerPath");
  validateAbsolutePosixPath(workspacePath, "workspacePath");
  if (runnerPath === workspacePath || runnerPath.startsWith(workspacePath + "/")) {
    throw new TypeError("runner executable must live outside the untrusted workspace");
  }
  if (!runnerPath.startsWith("/opt/uci/bin/")) {
    throw new TypeError("runner executable must live under the trusted /opt/uci/bin image directory");
  }
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1 || maxOutputBytes > 16 * 1024 * 1024) {
    throw new RangeError("maxOutputBytes must be between 1 byte and 16 MiB");
  }

  return async ({ sandbox, request, signal }) => {
    if (!sandbox || typeof sandbox.runCommand !== "function") {
      throw new TypeError("a Vercel Sandbox session is required");
    }
    if (!signal || signal.aborted) throw new Error("approved capability execution cancelled");
    if (!Array.isArray(request.allowedCapabilities) ||
        request.allowedCapabilities.length < 1 ||
        request.allowedCapabilities.length > EXECUTION_CAPABILITIES.length ||
        request.allowedCapabilities.some(capability => !EXECUTION_CAPABILITIES.includes(capability)) ||
        new Set(request.allowedCapabilities).size !== request.allowedCapabilities.length) {
      throw new TypeError("execution request contains unsupported or duplicate capabilities");
    }
    if (!Number.isSafeInteger(request.resources.timeoutSeconds) || request.resources.timeoutSeconds < 1) {
      throw new RangeError("execution timeout must be a positive safe integer");
    }

    const startedMs = now();
    if (!Number.isSafeInteger(startedMs) || startedMs < 0) throw new TypeError("clock returned an invalid timestamp");
    const startedAt = new Date(startedMs).toISOString();
    let exitCode = 0;
    const capabilityOutputs: Array<{
      capability: ExecutionCapability;
      exitCode: number;
      stdout: string;
      stderr: string;
    }> = [];

    for (const capability of request.allowedCapabilities as readonly ExecutionCapability[]) {
      if (signal.aborted) throw new Error("approved capability execution cancelled");
      const currentMs = now();
      if (!Number.isSafeInteger(currentMs) || currentMs < startedMs) {
        throw new TypeError("clock moved backwards or returned an invalid timestamp");
      }
      const remainingMs = request.resources.timeoutSeconds * 1000 - (currentMs - startedMs);
      if (remainingMs <= 0) {
        exitCode = 124;
        break;
      }

      // Fixed executable + fixed argument grammar. Only the signed capability
      // identifier varies; no PR-controlled command or shell is evaluated here.
      const result = await sandbox.runCommand(
        runnerPath,
        ["execute", "-Capability", capability, "-Workspace", workspacePath, "-TimeoutMs", String(remainingMs), "-OutputFormat", "Json"],
        { cwd: workspacePath, timeoutMs: remainingMs, signal }
      );
      if (!result || !Number.isSafeInteger(result.exitCode) || result.exitCode < 0 || result.exitCode > 255 ||
          typeof result.stdout !== "function" || typeof result.stderr !== "function") {
        throw new TypeError("trusted runner returned a malformed command result");
      }
      if (signal.aborted) throw new Error("approved capability execution cancelled");
      const [stdout, stderr] = await Promise.all([result.stdout(), result.stderr()]);
      if (typeof stdout !== "string" || typeof stderr !== "string" ||
          Buffer.byteLength(stdout, "utf8") + Buffer.byteLength(stderr, "utf8") > maxOutputBytes) {
        throw new RangeError("trusted runner output exceeded the configured limit");
      }
      exitCode = result.exitCode;
      capabilityOutputs.push({ capability, exitCode, stdout, stderr });
      if (exitCode !== 0) break;
    }

    if (signal.aborted) throw new Error("approved capability execution cancelled");
    const completedMs = now();
    if (!Number.isSafeInteger(completedMs) || completedMs < startedMs) {
      throw new TypeError("clock returned an invalid completion timestamp");
    }
    return {
      exitCode,
      startedAt,
      completedAt: new Date(completedMs).toISOString(),
      capabilityOutputs
    };
  };
}

function validateAbsolutePosixPath(value: string, label: string): void {
  if (typeof value !== "string" || !value.startsWith("/") || value === "/" ||
      value.endsWith("/") || value.includes("\\") || value.includes("\0") ||
      /[\u0000-\u001f\u007f]/.test(value) ||
      value.split("/").slice(1).some(part => part === "" || part === "." || part === "..")) {
    throw new TypeError(`${label} must be a canonical absolute POSIX path`);
  }
}
