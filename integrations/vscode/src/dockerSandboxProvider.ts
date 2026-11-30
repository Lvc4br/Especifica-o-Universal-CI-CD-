import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  validateExecutionRequest,
  validateExecutionRequestV2,
  type ExecutionReceipt,
  type ExecutionRequest,
  type ExecutionRequestV2
} from "@universal-cicd/contracts";
import { digestExecutionRequest } from "./executionApproval";
import { createExecutionRequestV2Digest } from "./executionAuthorization";
import type { SnapshotBoundExecutionProvider } from "./snapshotExecutionCoordinator";
import type { SnapshotExecutionLease } from "./workspaceSnapshotRegistry";
import type {
  IsolatedExecutionProvider,
  IsolatedExecutionProviderCapabilities
} from "./executionCoordinator";

export interface DockerAdapterRuntime {
  version: string;
  /** Absolute executable path inside the pinned runtime image. */
  entrypoint: string;
}

export interface DockerSandboxCommandOptions {
  timeoutMs: number;
  maxStdoutBytes: number;
  maxStderrBytes: number;
  capturePreviewBytes?: number;
}

export interface DockerSandboxCommandResult {
  exitCode: number | null;
  stdoutBytes: number;
  stderrBytes: number;
  stdoutPreview: string;
  stderrPreview: string;
  timedOut: boolean;
  stdoutLimitExceeded: boolean;
  stderrLimitExceeded: boolean;
}

export interface DockerSandboxCommandRunner {
  run(
    executable: string,
    args: readonly string[],
    options: DockerSandboxCommandOptions
  ): Promise<DockerSandboxCommandResult>;
}

export interface DockerSandboxProviderOptions {
  dockerExecutable?: string;
  /** Must be a locally available image reference pinned by sha256 digest. */
  runtimeImage: string;
  adapters: Readonly<Record<string, DockerAdapterRuntime>>;
  appVersion: string;
  createReceiptId: () => string;
  now?: () => Date;
  runner?: DockerSandboxCommandRunner;
  memoryBytes?: number;
  cpuCount?: number;
  tmpfsBytes?: number;
  maxProcesses?: number;
}

/**
 * Executes a trusted catalog adapter in a disposable, networkless Docker
 * container. The repository workspace is mounted read-only; scratch writes
 * are confined to a small tmpfs. No user environment values or secret values
 * are injected, but every readable file in the mounted workspace (including
 * any credentials or .env files present there) remains accessible to the job.
 */
export class DockerSandboxProvider implements IsolatedExecutionProvider {
  readonly capabilities: IsolatedExecutionProviderCapabilities;
  private readonly dockerExecutable: string;
  private readonly runtimeImage: string;
  private readonly memoryBytes: number;
  private readonly cpuCount: number;
  private readonly tmpfsBytes: number;
  private readonly maxProcesses: number;
  private readonly now: () => Date;
  private readonly runner: DockerSandboxCommandRunner;
  private readonly adapters: Readonly<Record<string, DockerAdapterRuntime>>;
  private readonly appVersion: string;
  private readonly createReceiptId: () => string;

  constructor(options: DockerSandboxProviderOptions) {
    this.dockerExecutable = options.dockerExecutable ?? "docker";
    this.runtimeImage = options.runtimeImage;
    this.memoryBytes = options.memoryBytes ?? 512 * 1024 * 1024;
    this.cpuCount = options.cpuCount ?? 1;
    this.tmpfsBytes = options.tmpfsBytes ?? 64 * 1024 * 1024;
    this.maxProcesses = options.maxProcesses ?? 32;
    this.now = options.now ?? (() => new Date());
    this.runner = options.runner ?? new NodeDockerSandboxCommandRunner();
    this.appVersion = options.appVersion;
    this.createReceiptId = options.createReceiptId;
    if (!options.adapters || typeof options.adapters !== "object" || Array.isArray(options.adapters)) {
      throw new TypeError("A trusted adapter runtime registry is required");
    }
    const adapterSnapshot: Record<string, DockerAdapterRuntime> = Object.create(null);
    const adapterEntries = Object.entries(options.adapters);
    if (adapterEntries.length === 0) throw new TypeError("Trusted adapter runtime registry cannot be empty");
    for (const [adapterId, runtime] of adapterEntries) {
      if (!/^[a-z][a-z0-9-]{1,63}$/.test(adapterId) ||
          !runtime || typeof runtime.version !== "string" ||
          !runtime.version.trim() || runtime.version.trim() !== runtime.version || runtime.version.length > 64 ||
          !isSafeContainerEntrypoint(runtime.entrypoint)) {
        throw new TypeError("Trusted adapter runtime registry contains an invalid entry");
      }
      adapterSnapshot[adapterId] = Object.freeze({ ...runtime });
    }
    this.adapters = Object.freeze(adapterSnapshot);

    if (!this.dockerExecutable.trim() || /[\r\n\0]/.test(this.dockerExecutable)) {
      throw new TypeError("dockerExecutable is invalid");
    }
    const repositoryDigest = /^[A-Za-z0-9][A-Za-z0-9._:/-]+@sha256:[a-f0-9]{64}$/i.test(this.runtimeImage);
    const localImageId = /^sha256:[a-f0-9]{64}$/i.test(this.runtimeImage);
    if (!repositoryDigest && !localImageId) {
      throw new TypeError("runtimeImage must be a repository sha256 digest or local sha256 image ID");
    }
    if (!Number.isSafeInteger(this.memoryBytes) ||
        this.memoryBytes < 64 * 1024 * 1024 || this.memoryBytes > 8 * 1024 * 1024 * 1024) {
      throw new TypeError("memoryBytes must be between 64 MiB and 8 GiB");
    }
    if (!Number.isFinite(this.cpuCount) || this.cpuCount < 0.1 || this.cpuCount > 8) {
      throw new TypeError("cpuCount must be between 0.1 and 8");
    }
    if (!Number.isSafeInteger(this.tmpfsBytes) ||
        this.tmpfsBytes < 1024 * 1024 || this.tmpfsBytes > 1024 * 1024 * 1024) {
      throw new TypeError("tmpfsBytes must be between 1 MiB and 1 GiB");
    }
    if (!Number.isSafeInteger(this.maxProcesses) || this.maxProcesses < 1 || this.maxProcesses > 32) {
      throw new TypeError("maxProcesses must be between 1 and 32");
    }
    if (typeof options.createReceiptId !== "function" ||
        typeof options.appVersion !== "string" || !options.appVersion.trim() || options.appVersion.trim() !== options.appVersion || options.appVersion.length > 64 || /[\r\n\0]/.test(options.appVersion)) {
      throw new TypeError("appVersion and receipt ID factory are required");
    }

    this.capabilities = Object.freeze({
      isolation: "ephemeral",
      workspaceAccess: "read-only",
      networkAccess: "disabled",
      secretAccess: "workspace-files-readable",
      hostFilesystemAccess: "disabled",
      timeoutEnforced: true,
      outputCapsEnforced: true,
      cleanupGuaranteed: true,
      maxProcesses: this.maxProcesses
    });
  }

  async execute(input: {
    request: ExecutionRequest;
    grantId: string;
  }): Promise<ExecutionReceipt> {
    const request = input.request;
    const validation = validateExecutionRequest(request);
    if (!validation.valid) {
      throw new TypeError("Docker provider received an invalid execution request");
    }
    if (!input.grantId || input.grantId.trim() !== input.grantId) {
      throw new TypeError("grantId is required");
    }
    if (request.limits.maxProcesses > this.maxProcesses) {
      throw new Error("Request process limit exceeds Docker provider capability");
    }

    const adapter = this.adapters[request.adapter.id];
    if (!adapter || adapter.version !== request.adapter.version) {
      throw new Error("Adapter is not registered in the trusted Docker runtime catalog");
    }
    if (request.invocation.executableId !== request.adapter.id) {
      throw new Error("Execution identity does not match the trusted adapter ID");
    }
    if (!isSafeContainerEntrypoint(adapter.entrypoint)) {
      throw new Error("Trusted adapter entrypoint is invalid");
    }

    const { workspaceRoot, containerWorkingDirectory } =
      await resolveWorkspacePaths(request);
    if (workspaceRoot.includes(",") || /[\r\n\0]/.test(workspaceRoot)) {
      throw new Error("Workspace path cannot be represented safely in Docker mount syntax");
    }

    const requestDigest = digestExecutionRequest(request);
    // A request digest is stable across retries and approvals. Container names
    // must instead be per-attempt so concurrent retries cannot collide or
    // clean up one another's running containers.
    const containerName = "uci-" + randomUUID();
    const dockerArgs = buildDockerRunArgs({
      containerName,
      workspaceRoot,
      containerWorkingDirectory,
      runtimeImage: this.runtimeImage,
      entrypoint: adapter.entrypoint,
      args: request.invocation.args,
      memoryBytes: this.memoryBytes,
      cpuCount: this.cpuCount,
      tmpfsBytes: this.tmpfsBytes,
      maxProcesses: request.limits.maxProcesses
    });

    const startedAt = this.readClock().toISOString();
    let result: DockerSandboxCommandResult | undefined;
    let executionError: unknown;
    let completedAt: string | undefined;
    try {
      result = await this.runner.run(this.dockerExecutable, dockerArgs, {
        timeoutMs: request.limits.timeoutMs,
        maxStdoutBytes: request.limits.maxStdoutBytes,
        maxStderrBytes: request.limits.maxStderrBytes
      });
    } catch (error) {
      executionError = error;
    }
    try {
      completedAt = this.readClock().toISOString();
    } catch (clockError) {
      executionError ??= clockError;
    }

    try {
      await this.cleanupContainer(containerName);
    } catch (cleanupError) {
      if (executionError) {
        throw new AggregateError(
          [executionError, cleanupError],
          "Docker execution and container cleanup both failed"
        );
      }
      throw cleanupError;
    }
    if (executionError) throw executionError;
    if (!result || !completedAt) throw new Error("Docker runner returned no valid result"); 
    assertDockerCommandResult(result);

    const stdoutExceeded = result.stdoutLimitExceeded;
    const stderrExceeded = result.stderrLimitExceeded;
    const warnings: string[] = [];
    if (result.timedOut) warnings.push("execution_timeout_reached");
    if (stdoutExceeded) warnings.push("stdout_limit_exceeded");
    if (stderrExceeded) warnings.push("stderr_limit_exceeded");

    const outcome = result.timedOut
      ? "timed-out"
      : stdoutExceeded || stderrExceeded
        ? "failed"
        : result.exitCode === 0
          ? "succeeded"
          : "failed";

    return {
      receiptVersion: "1",
      receiptId: this.createReceiptId(),
      requestDigest,
      workspaceIdentityDigest: request.workspace.identityDigest,
      adapterId: request.adapter.id,
      adapterVersion: request.adapter.version,
      policyRevision: request.policyRevision,
      grantId: input.grantId,
      startedAt,
      completedAt,
      outcome,
      ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
      stdout: {
        bytes: Math.min(result.stdoutBytes, request.limits.maxStdoutBytes),
        truncated: stdoutExceeded
      },
      stderr: {
        bytes: Math.min(result.stderrBytes, request.limits.maxStderrBytes),
        truncated: stderrExceeded
      },
      warnings,
      host: {
        platform: process.platform,
        appVersion: this.appVersion
      }
    };
  }

  /**
   * Creates a V2-only provider adapter whose sole workspace mount is the
   * verified snapshot lease. The legacy V1 provider capability remains
   * workspace-files-readable and therefore remains blocked.
   */
  createSnapshotBoundProvider(): SnapshotBoundExecutionProvider {
    return Object.freeze({
      // A filtered snapshot reduces exposure but the heuristic scanner cannot
      // prove selected files are secret-free. Keep the coordinator fail-closed.
      capabilities: Object.freeze({ ...this.capabilities, secretAccess: "workspace-files-readable" as const }),
      execute: (input: {
        request: ExecutionRequestV2;
        grantId: string;
        snapshot: SnapshotExecutionLease;
      }) => this.executeSnapshot(input)
    });
  }

  private async executeSnapshot(input: {
    request: ExecutionRequestV2;
    grantId: string;
    snapshot: SnapshotExecutionLease;
  }): Promise<ExecutionReceipt> {
    const request = input.request;
    const validation = validateExecutionRequestV2(request);
    if (!validation.valid) throw new TypeError("Docker snapshot provider received an invalid V2 request");
    if (!input.grantId || input.grantId.trim() !== input.grantId) throw new TypeError("grantId is required");
    if (request.limits.maxProcesses > this.maxProcesses) throw new Error("Request process limit exceeds Docker provider capability");

    const adapter = this.adapters[request.adapter.id];
    if (!adapter || adapter.version !== request.adapter.version ||
        request.invocation.executableId !== request.adapter.id ||
        !isSafeContainerEntrypoint(adapter.entrypoint)) {
      throw new Error("Adapter is not registered in the trusted Docker runtime catalog");
    }

    const manifest = input.snapshot.manifest;
    if (manifest.protocolVersion !== "1" ||
        manifest.snapshotId !== request.snapshot.snapshotId ||
        manifest.digest !== request.snapshot.manifestDigest ||
        manifest.files.length !== request.snapshot.fileCount ||
        manifest.totalBytes !== request.snapshot.totalBytes) {
      throw new Error("Snapshot lease metadata does not match the approved V2 request");
    }

    const snapshotRoot = await fs.realpath(input.snapshot.directory);
    const rootInfo = await fs.lstat(snapshotRoot);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error("Snapshot mount root is not a regular directory");
    const relativeWorkingDirectory = request.invocation.workingDirectory;
    const hostWorkingDirectory = relativeWorkingDirectory === "."
      ? snapshotRoot
      : resolve(snapshotRoot, ...relativeWorkingDirectory.split("/"));
    const resolvedWorkingDirectory = await fs.realpath(hostWorkingDirectory);
    const pathFromSnapshot = relative(snapshotRoot, resolvedWorkingDirectory);
    if (pathFromSnapshot === ".." || pathFromSnapshot.startsWith(".." + sep) ||
        isAbsolute(pathFromSnapshot) || !(await fs.stat(resolvedWorkingDirectory)).isDirectory()) {
      throw new Error("Snapshot working directory escapes the approved snapshot");
    }
    if (snapshotRoot.includes(",") || /[\r\n\0]/.test(snapshotRoot)) {
      throw new Error("Snapshot path cannot be represented safely in Docker mount syntax");
    }
    const containerWorkingDirectory = relativeWorkingDirectory === "."
      ? "/workspace"
      : "/workspace/" + relativeWorkingDirectory;

    const requestDigest = createExecutionRequestV2Digest(request);
    const containerName = "uci-" + randomUUID();
    const dockerArgs = buildDockerRunArgs({
      containerName,
      workspaceRoot: snapshotRoot,
      containerWorkingDirectory,
      runtimeImage: this.runtimeImage,
      entrypoint: adapter.entrypoint,
      args: request.invocation.args,
      memoryBytes: this.memoryBytes,
      cpuCount: this.cpuCount,
      tmpfsBytes: this.tmpfsBytes,
      maxProcesses: request.limits.maxProcesses
    });

    // Re-verify immediately before Docker receives the only bind mount.
    await input.snapshot.verify();
    const startedAt = this.readClock().toISOString();
    let result: DockerSandboxCommandResult | undefined;
    let executionError: unknown;
    let completedAt: string | undefined;
    try {
      result = await this.runner.run(this.dockerExecutable, dockerArgs, {
        timeoutMs: request.limits.timeoutMs,
        maxStdoutBytes: request.limits.maxStdoutBytes,
        maxStderrBytes: request.limits.maxStderrBytes
      });
    } catch (error) {
      executionError = error;
    }
    try {
      completedAt = this.readClock().toISOString();
    } catch (clockError) {
      executionError ??= clockError;
    }
    try {
      await this.cleanupContainer(containerName);
    } catch (cleanupError) {
      if (executionError) throw new AggregateError([executionError, cleanupError], "Docker snapshot execution and cleanup both failed");
      throw cleanupError;
    }
    if (executionError) throw executionError;
    if (!result || !completedAt) throw new Error("Docker runner returned no valid snapshot result");
    assertDockerCommandResult(result);

    const warnings: string[] = [];
    if (result.timedOut) warnings.push("execution_timeout_reached");
    if (result.stdoutLimitExceeded) warnings.push("stdout_limit_exceeded");
    if (result.stderrLimitExceeded) warnings.push("stderr_limit_exceeded");
    const outcome = result.timedOut ? "timed-out" :
      result.stdoutLimitExceeded || result.stderrLimitExceeded ? "failed" :
      result.exitCode === 0 ? "succeeded" : "failed";
    return {
      receiptVersion: "1",
      receiptId: this.createReceiptId(),
      requestDigest,
      workspaceIdentityDigest: request.workspace.identityDigest,
      adapterId: request.adapter.id,
      adapterVersion: request.adapter.version,
      policyRevision: request.policyRevision,
      grantId: input.grantId,
      startedAt,
      completedAt,
      outcome,
      ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
      stdout: { bytes: Math.min(result.stdoutBytes, request.limits.maxStdoutBytes), truncated: result.stdoutLimitExceeded },
      stderr: { bytes: Math.min(result.stderrBytes, request.limits.maxStderrBytes), truncated: result.stderrLimitExceeded },
      warnings,
      host: { platform: process.platform, appVersion: this.appVersion }
    };
  }

  private readClock(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new TypeError("Docker provider clock returned an invalid date");
    }
    return value;
  }

  private async cleanupContainer(containerName: string): Promise<void> {
    const list = await this.runner.run(
      this.dockerExecutable,
      ["ps", "-aq", "--filter", `name=^/${containerName}$`],
      { timeoutMs: 10_000, maxStdoutBytes: 1024, maxStderrBytes: 4096, capturePreviewBytes: 1024 }
    );
    if (list.exitCode !== 0 || list.timedOut) {
      throw new Error("Could not verify Docker sandbox container cleanup");
    }
    const containerId = list.stdoutPreview.trim().split(/\s+/)[0];
    if (!containerId) return;

    const removed = await this.runner.run(
      this.dockerExecutable,
      ["rm", "-f", containerId],
      { timeoutMs: 10_000, maxStdoutBytes: 1024, maxStderrBytes: 4096, capturePreviewBytes: 1024 }
    );
    if (removed.exitCode !== 0 || removed.timedOut) {
      throw new Error("Docker sandbox container could not be removed");
    }
  }
}

export class NodeDockerSandboxCommandRunner implements DockerSandboxCommandRunner {
  run(
    executable: string,
    args: readonly string[],
    options: DockerSandboxCommandOptions
  ): Promise<DockerSandboxCommandResult> {
    if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 ||
        !Number.isSafeInteger(options.maxStdoutBytes) || options.maxStdoutBytes < 0 ||
        !Number.isSafeInteger(options.maxStderrBytes) || options.maxStderrBytes < 0) {
      return Promise.reject(new TypeError("Docker command limits are invalid"));
    }

    return new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(executable, [...args], {
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      });
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let stdoutPreview = "";
      let stderrPreview = "";
      let timedOut = false;
      let stdoutLimitExceeded = false;
      let stderrLimitExceeded = false;
      let terminating = false;
      let settled = false;
      const previewLimit = Math.max(0, Math.min(options.capturePreviewBytes ?? 0, 4096));
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let forceKill: ReturnType<typeof setTimeout> | undefined;

      const terminate = (): void => {
        if (terminating) return;
        terminating = true;
        child.kill("SIGTERM");
        forceKill = setTimeout(() => child.kill("SIGKILL"), 1_000);
      };
      const appendPreview = (current: string, chunk: Buffer): string => {
        if (Buffer.byteLength(current) >= previewLimit) return current;
        const remaining = previewLimit - Buffer.byteLength(current);
        return current + chunk.subarray(0, remaining).toString("utf8");
      };
      const clearTimers = (): void => {
        if (timeout) clearTimeout(timeout);
        if (forceKill) clearTimeout(forceKill);
      };

      child.stdout.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        stdoutPreview = appendPreview(stdoutPreview, chunk);
        if (stdoutBytes > options.maxStdoutBytes) {
          stdoutLimitExceeded = true;
          terminate();
        }
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderrBytes += chunk.length;
        stderrPreview = appendPreview(stderrPreview, chunk);
        if (stderrBytes > options.maxStderrBytes) {
          stderrLimitExceeded = true;
          terminate();
        }
      });
      child.once("error", error => {
        if (settled) return;
        settled = true;
        clearTimers();
        rejectPromise(error);
      });
      child.once("close", code => {
        if (settled) return;
        settled = true;
        clearTimers();
        resolvePromise({
          exitCode: code,
          stdoutBytes,
          stderrBytes,
          stdoutPreview,
          stderrPreview,
          timedOut,
          stdoutLimitExceeded,
          stderrLimitExceeded
        });
      });

      timeout = setTimeout(() => {
        timedOut = true;
        terminate();
      }, options.timeoutMs);
    });
  }
}

function assertDockerCommandResult(result: DockerSandboxCommandResult): void {
  if ((result.exitCode !== null && (!Number.isSafeInteger(result.exitCode) ||
      result.exitCode < -2_147_483_648 || result.exitCode > 2_147_483_647)) ||
      !Number.isSafeInteger(result.stdoutBytes) || result.stdoutBytes < 0 ||
      !Number.isSafeInteger(result.stderrBytes) || result.stderrBytes < 0 ||
      typeof result.stdoutPreview !== "string" || typeof result.stderrPreview !== "string" ||
      typeof result.timedOut !== "boolean" ||
      typeof result.stdoutLimitExceeded !== "boolean" ||
      typeof result.stderrLimitExceeded !== "boolean") {
    throw new TypeError("Docker command runner returned a malformed result");
  }
}

function buildDockerRunArgs(input: {
  containerName: string;
  workspaceRoot: string;
  containerWorkingDirectory: string;
  runtimeImage: string;
  entrypoint: string;
  args: readonly string[];
  memoryBytes: number;
  cpuCount: number;
  tmpfsBytes: number;
  maxProcesses: number;
}): string[] {
  return [
    "run",
    "--rm",
    "--pull=never",
    "--name", input.containerName,
    "--network=none",
    "--read-only",
    "--user=65532:65532",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    "--pids-limit", String(input.maxProcesses),
    "--memory", String(input.memoryBytes),
    "--memory-swap", String(input.memoryBytes),
    "--cpus", String(input.cpuCount),
    "--log-driver=none",
    "--ipc=private",
    "--pid=private",
    "--uts=private",
    "--tmpfs", `/tmp:rw,noexec,nosuid,nodev,uid=65532,gid=65532,mode=1777,size=${input.tmpfsBytes}`,
    "--env", "HOME=/tmp",
    "--env", "TMPDIR=/tmp",
    "--mount", `type=bind,source=${input.workspaceRoot},target=/workspace,readonly`,
    "--workdir", input.containerWorkingDirectory,
    "--entrypoint", input.entrypoint,
    input.runtimeImage,
    ...input.args
  ];
}

async function resolveWorkspacePaths(
  request: ExecutionRequest
): Promise<{ workspaceRoot: string; containerWorkingDirectory: string }> {
  let workspaceRoot: string;
  try {
    const workspaceUrl = new URL(request.workspace.canonicalUri);
    if (workspaceUrl.protocol !== "file:") {
      throw new TypeError("Only local file workspaces are supported by Docker provider");
    }
    workspaceRoot = await fs.realpath(fileURLToPath(workspaceUrl));
  } catch {
    throw new TypeError("Workspace URI must resolve to an existing local directory");
  }
  const workspaceInfo = await fs.stat(workspaceRoot);
  if (!workspaceInfo.isDirectory()) {
    throw new TypeError("Workspace URI must identify a directory");
  }

  if (!isAbsolute(request.invocation.workingDirectory)) {
    throw new TypeError("Execution working directory must be an absolute host path");
  }
  const workingDirectory = await fs.realpath(resolve(request.invocation.workingDirectory));
  const workingInfo = await fs.stat(workingDirectory);
  if (!workingInfo.isDirectory()) {
    throw new TypeError("Execution working directory must be a directory");
  }

  const relativePath = relative(workspaceRoot, workingDirectory);
  if (relativePath === ".." || relativePath.startsWith(".." + sep) || isAbsolute(relativePath)) {
    throw new Error("Execution working directory escapes the canonical workspace");
  }
  const containerWorkingDirectory = relativePath
    ? "/workspace/" + relativePath.split(sep).join("/")
    : "/workspace";

  return { workspaceRoot, containerWorkingDirectory };
}

function isSafeContainerEntrypoint(value: string): boolean {
  if (typeof value !== "string" || !value.startsWith("/") ||
      value.length > 256 || /[\r\n\0]/.test(value)) return false;
  return value.split("/").slice(1).every(segment => segment.length > 0 && segment !== "." && segment !== "..");
}
