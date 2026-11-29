import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  validateExecutionPolicy,
  validateExecutionRequest,
  type ExecutionPolicy,
  type ExecutionReceipt,
  type ExecutionRequest
} from "@universal-cicd/contracts";
import { canonicalizeExecutionValue, createExecutionRequestDigest, isForbiddenExecutionEnvironmentKey, type HostApprovalGrantStore } from "./executionAuthorization.js";

export interface TrustedProcessRunnerDependencies {
  grantStore: HostApprovalGrantStore;
  resolveExecutable(executableId: string): Promise<string>;
  resolveWorkspaceRoot(canonicalWorkspaceUri: string): Promise<string>;
  validateWorkspaceIdentity(workspace: ExecutionRequest["workspace"]): Promise<boolean>;
  validateAdapter(adapter: ExecutionRequest["adapter"], executableId: string): Promise<boolean>;
  resolveEnvironment(keys: readonly string[]): Promise<Record<string, string>>;
  redactOutput(text: string, stream: "stdout" | "stderr"): string;
  appVersion: string;
  now?: () => number;
  spawnProcess?: typeof spawn;
  terminateProcessTree?: (child: ChildProcess) => Promise<void>;
}
export interface TrustedProcessRunInput {
  request: ExecutionRequest;
  policy: ExecutionPolicy;
  signal?: AbortSignal;
}
interface CapturedOutput { chunks: Buffer[]; bytes: number; truncated: boolean; }

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." &&
    !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
}
function capture(output: CapturedOutput, chunk: Buffer, limit: number): void {
  output.bytes += chunk.length;
  const captured = output.chunks.reduce((sum, part) => sum + part.length, 0);
  const remaining = Math.max(0, limit - captured);
  if (remaining > 0) output.chunks.push(chunk.subarray(0, remaining));
  if (chunk.length > remaining) output.truncated = true;
}
function preview(output: CapturedOutput, redact: (text: string) => string): string | undefined {
  if (output.chunks.length === 0) return undefined;
  return redact(Buffer.concat(output.chunks).toString("utf8")).slice(0, 16_384);
}

async function terminateProcessTreeDefault(child: ChildProcess): Promise<void> {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
    const taskkill = path.join(systemRoot, "System32", "taskkill.exe");
    await new Promise<void>(resolve => {
      const killer = spawn(taskkill, ["/PID", String(child.pid), "/T", "/F"], {
        shell: false, windowsHide: true, stdio: "ignore"
      });
      killer.once("error", () => resolve());
      killer.once("close", () => resolve());
    });
    return;
  }
  try { process.kill(-child.pid, "SIGTERM"); } catch { /* already exited */ }
  await new Promise(resolve => setTimeout(resolve, 750));
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* already exited */ }
}

/**
 * Host-side process runner. It consumes a one-use grant immediately before
 * spawn, uses no shell and no ambient environment, and enforces physical paths,
 * timeout, cancellation, output caps, and process-tree termination.
 */
export class TrustedProcessRunner {
  private running = false;

  constructor(private readonly dependencies: TrustedProcessRunnerDependencies) {}

  async run(input: TrustedProcessRunInput): Promise<ExecutionReceipt> {
    if (this.running) throw new Error("A trusted process is already running in this host runner.");
    this.running = true;
    try {
    const request = JSON.parse(canonicalizeExecutionValue(input.request)) as ExecutionRequest;
    const policy = JSON.parse(canonicalizeExecutionValue(input.policy)) as ExecutionPolicy;
    const requestValidation = validateExecutionRequest(request);
    const policyValidation = validateExecutionPolicy(policy);
    if (!requestValidation.valid || !policyValidation.valid ||
        request.policyRevision !== policy.revision ||
        !policy.allowedAdapterIds.includes(request.adapter.id) ||
        request.action.some(action => !policy.allowedActions.includes(action) ||
          (action !== "read-only" && action !== "tool-execution")) ||
        !request.action.includes("tool-execution") ||
        !policy.requireApprovalFor.includes("tool-execution") ||
        policy.allowNetwork || policy.allowSecrets || policy.allowWorkspaceWrites ||
        request.limits.timeoutMs > policy.maxTimeoutMs ||
        request.limits.maxStdoutBytes > policy.maxStdoutBytes ||
        request.limits.maxStderrBytes > policy.maxStderrBytes ||
        request.limits.maxProcesses > policy.maxProcesses ||
        request.limits.maxProcesses !== 1 ||
        request.invocation.environmentKeys.some(key =>
          !policy.allowedEnvironmentKeys.includes(key) || isForbiddenExecutionEnvironmentKey(key))) {
      throw new Error("Execution request is blocked by host policy.");
    }
    if (input.signal?.aborted) throw new Error("Execution was cancelled before authorization.");

    if (!(await this.dependencies.validateWorkspaceIdentity(request.workspace))) {
      throw new Error("Workspace identity changed after approval.");
    }
    if (!(await this.dependencies.validateAdapter(request.adapter, request.invocation.executableId))) {
      throw new Error("Trusted adapter catalog changed after approval.");
    }
    const workspaceRoot = await realpath(await this.dependencies.resolveWorkspaceRoot(request.workspace.canonicalUri));
    if (!(await stat(workspaceRoot)).isDirectory()) throw new Error("Resolved workspace root is not a directory.");
    const workingDirectory = await realpath(request.invocation.workingDirectory);
    if (!(await stat(workingDirectory)).isDirectory() || !isWithin(workspaceRoot, workingDirectory)) {
      throw new Error("Execution working directory is outside the physical workspace.");
    }

    const executableCandidate = await this.dependencies.resolveExecutable(request.invocation.executableId);
    if (!path.isAbsolute(executableCandidate)) throw new Error("Trusted executable resolver must return an absolute path.");
    const executable = await realpath(executableCandidate);
    if (!(await stat(executable)).isFile()) throw new Error("Resolved executable is not a file.");

    const environment = await this.dependencies.resolveEnvironment(request.invocation.environmentKeys);
    if (!environment || typeof environment !== "object" || Array.isArray(environment) ||
        (Object.getPrototypeOf(environment) !== Object.prototype && Object.getPrototypeOf(environment) !== null) ||
        Object.keys(environment).length !== request.invocation.environmentKeys.length ||
        Object.keys(environment).some(key => !request.invocation.environmentKeys.includes(key) || isForbiddenExecutionEnvironmentKey(key)) ||
        Object.entries(environment).some(([key, value]) =>
          !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== "string" ||
          value.length > 32_768 || /[\u0000]/.test(value))) {
      throw new Error("Host environment resolver returned keys or values outside the request.");
    }

    if (input.signal?.aborted) throw new Error("Execution was cancelled before authorization.");
    const now = this.dependencies.now?.() ?? Date.now();
    if (!Number.isSafeInteger(now) || now < 0) throw new TypeError("Invalid host clock.");
    const grant = this.dependencies.grantStore.consumeForRequest(request, now);
    if (!grant) throw new Error("Execution approval is missing, expired, mismatched, or already consumed.");

    return await this.spawnAndCollect({
      request, grantId: grant.grantId, executable, workingDirectory,
      environment, signal: input.signal
    });
    } finally {
      this.running = false;
    }
  }

  private async spawnAndCollect(input: {
    request: ExecutionRequest; grantId: string; executable: string;
    workingDirectory: string; environment: Record<string, string>; signal?: AbortSignal;
  }): Promise<ExecutionReceipt> {
    const startedAtMs = this.dependencies.now?.() ?? Date.now();
    const stdout: CapturedOutput = { chunks: [], bytes: 0, truncated: false };
    const stderr: CapturedOutput = { chunks: [], bytes: 0, truncated: false };
    const spawnProcess = this.dependencies.spawnProcess ?? spawn;
    const child = spawnProcess(input.executable, [...input.request.invocation.args], {
      cwd: input.workingDirectory,
      env: { ...input.environment },
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    let outcome: ExecutionReceipt["outcome"] = "failed";
    let cancelled = false;
    let timedOut = false;
    let closed = false;
    let termination: Promise<void> | undefined;
    const terminate = () => {
      if (!termination) termination = (this.dependencies.terminateProcessTree ?? terminateProcessTreeDefault)(child);
      return termination;
    };
    const onAbort = () => {
      cancelled = true;
      void terminate().catch(() => undefined);
    };
    input.signal?.addEventListener("abort", onAbort, { once: true });
    const timeout = setTimeout(() => {
      timedOut = true;
      void terminate().catch(() => undefined);
    }, input.request.limits.timeoutMs);
    child.stdout?.on("data", (chunk: Buffer | string) =>
      capture(stdout, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk), input.request.limits.maxStdoutBytes));
    child.stderr?.on("data", (chunk: Buffer | string) =>
      capture(stderr, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk), input.request.limits.maxStderrBytes));

    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>(resolve => {
      let spawnError: Error | undefined;
      child.once("error", error => { spawnError = error; });
      child.once("close", (code, signal) => {
        closed = true;
        resolve({ code, signal, ...(spawnError ? { error: spawnError } : {}) });
      });
    }).finally(() => {
      clearTimeout(timeout);
      input.signal?.removeEventListener("abort", onAbort);
    });

    if (termination) await termination.catch(() => undefined);
    if (timedOut) outcome = "timed-out";
    else if (cancelled) outcome = "cancelled";
    else if (!result.error && result.code === 0) outcome = "succeeded";
    else outcome = "failed";

    const completedAtMs = this.dependencies.now?.() ?? Date.now();
    if (!Number.isSafeInteger(completedAtMs) || completedAtMs < startedAtMs) throw new TypeError("Invalid host completion clock.");
    const redact = (text: string, stream: "stdout" | "stderr") => {
      const value = this.dependencies.redactOutput(text, stream);
      return typeof value === "string" ? value : "[output redaction failed]";
    };
    let stdoutPreview: string | undefined;
    let stderrPreview: string | undefined;
    let redactionFailed = false;
    try { stdoutPreview = preview(stdout, text => redact(text, "stdout")); } catch { redactionFailed = true; }
    try { stderrPreview = preview(stderr, text => redact(text, "stderr")); } catch { redactionFailed = true; }
    return {
      receiptVersion: "1",
      receiptId: randomUUID(),
      requestDigest: createExecutionRequestDigest(input.request),
      workspaceIdentityDigest: input.request.workspace.identityDigest,
      adapterId: input.request.adapter.id,
      adapterVersion: input.request.adapter.version,
      policyRevision: input.request.policyRevision,
      grantId: input.grantId,
      startedAt: new Date(startedAtMs).toISOString(),
      completedAt: new Date(completedAtMs).toISOString(),
      outcome,
      ...(result.code !== null ? { exitCode: result.code } : {}),
      stdout: {
        bytes: stdout.bytes,
        ...(stdoutPreview !== undefined ? { redactedPreview: stdoutPreview } : {}),
        truncated: stdout.truncated
      },
      stderr: {
        bytes: stderr.bytes,
        ...(stderrPreview !== undefined ? { redactedPreview: stderrPreview } : {}),
        truncated: stderr.truncated
      },
      warnings: [
        ...(result.error ? ["Process start failed: " + result.error.message.slice(0, 300)] : []),
        ...(result.signal ? ["Process terminated by signal " + result.signal] : []),
        ...(redactionFailed ? ["Output redaction failed; preview omitted."] : []),
        ...(!closed ? ["Process close event was not observed."] : [])
      ],
      host: { platform: process.platform, appVersion: this.dependencies.appVersion }
    };
  }
}

