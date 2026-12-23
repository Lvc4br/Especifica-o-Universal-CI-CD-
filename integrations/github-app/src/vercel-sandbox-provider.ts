import { randomUUID } from "node:crypto";
import type {
  IsolatedRunnerHandle,
  IsolatedRunnerProvider,
  IsolatedRunnerRequest,
  IsolatedRunnerResult
} from "./isolated-runner.js";

export interface VercelSandboxFile {
  path: string;
  content: Uint8Array;
}

export interface VercelSandboxCommandResult {
  exitCode: number;
  stdout(): Promise<string>;
  stderr(): Promise<string>;
}

/** Minimal SDK surface used by this adapter; the real @vercel/sandbox SDK is injected. */
export interface VercelSandboxSession {
  readonly sandboxId?: string;
  readonly name?: string;
  readonly vcpus?: number;
  readonly memory?: number;
  writeFiles(files: Array<{ path: string; content: Uint8Array }>): Promise<void>;
  runCommand(command: string, args?: string[], options?: {
    cwd?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<VercelSandboxCommandResult>;
  stop(): Promise<unknown>;
}

export interface VercelSandboxCreateOptions {
  image: string;
  timeout: number;
  persistent: false;
  networkPolicy: "deny-all";
  resources: { vcpus: number };
  signal?: AbortSignal;
}

export interface VercelSandboxSdk {
  create(options: VercelSandboxCreateOptions): Promise<VercelSandboxSession>;
}

export interface VercelSandboxProviderOptions {
  sdk: VercelSandboxSdk;
  /** Immutable, operator-controlled image reference; mutable tags are rejected by deployment policy. */
  image: string;
  /** Trusted control-plane checkout/packaging. Never implement this by running PR scripts. */
  resolveSourceFiles(request: Readonly<IsolatedRunnerRequest>, signal: AbortSignal): Promise<readonly VercelSandboxFile[]>;
  /** Trusted plan executor. It must map only the signed capabilities to allowlisted commands. */
  executeApprovedCapabilities(input: {
    sandbox: VercelSandboxSession;
    request: Readonly<IsolatedRunnerRequest>;
    signal: AbortSignal;
  }): Promise<Omit<IsolatedRunnerResult, "executionId">>;
  maxSourceFiles?: number;
  maxSourceBytes?: number;
  workspacePath?: string;
  maxSessionDurationSeconds?: number;
  /** Verified plan cap; defaults to the connected Hobby plan's 4 vCPUs. */
  maxVcpus?: number;
}

const DEFAULT_MAX_FILES = 2_000;
const DEFAULT_MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const DEFAULT_WORKSPACE = "/vercel/sandbox/workspace";
const HOBBY_MAX_SESSION_SECONDS = 45 * 60;

export class VercelSandboxProvider implements IsolatedRunnerProvider {
  private readonly options: VercelSandboxProviderOptions;

  constructor(options: VercelSandboxProviderOptions) {
    if (!options || !options.sdk || typeof options.sdk.create !== "function") {
      throw new TypeError("Vercel Sandbox SDK adapter is required");
    }
    if (typeof options.image !== "string" || !/^[^\s@]+@sha256:[a-f0-9]{64}$/.test(options.image)) {
      throw new TypeError("runner image must be pinned by sha256 digest");
    }
    if (typeof options.resolveSourceFiles !== "function" ||
        typeof options.executeApprovedCapabilities !== "function") {
      throw new TypeError("trusted source resolver and approved-plan executor are required");
    }
    const maxFiles = options.maxSourceFiles ?? DEFAULT_MAX_FILES;
    const maxBytes = options.maxSourceBytes ?? DEFAULT_MAX_SOURCE_BYTES;
    const maxSession = options.maxSessionDurationSeconds ?? HOBBY_MAX_SESSION_SECONDS;
    const maxVcpus = options.maxVcpus ?? 4;
    if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > DEFAULT_MAX_FILES ||
        !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > DEFAULT_MAX_SOURCE_BYTES) {
      throw new RangeError("source limits must stay within 1-2000 files and 1-25 MiB");
    }
    if (!Number.isSafeInteger(maxVcpus) || maxVcpus < 1 || maxVcpus > 32) {
      throw new RangeError("maximum vCPU allocation must be between 1 and 32");
    }
    if (!Number.isSafeInteger(maxSession) || maxSession < 60 || maxSession > 86_400) {
      throw new RangeError("maximum session duration must be between 60 seconds and 24 hours");
    }
    this.options = options;
  }

  async start(request: Readonly<IsolatedRunnerRequest>, signal: AbortSignal): Promise<IsolatedRunnerHandle> {
    if (signal.aborted) throw new Error("runner startup cancelled");
    if (!Number.isFinite(request.resources.cpuLimit) || request.resources.cpuLimit <= 0) {
      throw new RangeError("requested CPU limit must be a positive finite number");
    }
    const vcpus = Math.ceil(request.resources.cpuLimit);
    const maxVcpus = this.options.maxVcpus ?? 4;
    if (vcpus !== 1 && vcpus % 2 !== 0) {
      throw new RangeError("Vercel Sandbox supports one or an even number of vCPUs");
    }
    if (vcpus > maxVcpus) {
      throw new RangeError("requested vCPUs exceed the configured Vercel plan limit");
    }
    const memory = vcpus * 2048;
    if (request.resources.memoryLimitMb !== memory) {
      throw new RangeError("requested memory must exactly match Vercel Sandbox memory for allocated vCPUs");
    }
    const maxSession = this.options.maxSessionDurationSeconds ?? HOBBY_MAX_SESSION_SECONDS;
    if (!Number.isSafeInteger(request.resources.timeoutSeconds) ||
        request.resources.timeoutSeconds < 1 || request.resources.timeoutSeconds > maxSession) {
      throw new RangeError("requested timeout exceeds configured Vercel Sandbox plan limit");
    }

    // Resolve and validate all untrusted source before provisioning billable compute.
    // The trusted resolver must verify the exact PR head and never execute repository code.
    const files = await this.options.resolveSourceFiles(request, signal);
    if (!Array.isArray(files) || files.length > (this.options.maxSourceFiles ?? DEFAULT_MAX_FILES)) {
      throw new RangeError("source file count exceeds configured limit");
    }
    let totalBytes = 0;
    const seen = new Set<string>();
    const root = this.options.workspacePath ?? DEFAULT_WORKSPACE;
    if (typeof root !== "string" || !root.startsWith("/") || root === "/" || root.endsWith("/") ||
        root.includes("\\") || root.includes("\0") ||
        root.split("/").slice(1).some(part => part === "" || part === "." || part === "..")) {
      throw new TypeError("workspace path must be an absolute safe POSIX path");
    }
    const upload = files.map(file => {
      if (!file || typeof file !== "object") throw new TypeError("source file entry must be an object");
      const normalized = validateRelativePath(file.path);
      const collisionKey = normalized.toLowerCase();
      if (seen.has(collisionKey)) throw new TypeError("duplicate or case-colliding source path");
      seen.add(collisionKey);
      if (!(file.content instanceof Uint8Array)) throw new TypeError("source content must be bytes");
      totalBytes += file.content.byteLength;
      if (!Number.isSafeInteger(totalBytes) ||
          totalBytes > (this.options.maxSourceBytes ?? DEFAULT_MAX_SOURCE_BYTES)) {
        throw new RangeError("source archive exceeds configured byte limit");
      }
      return { path: root + "/" + normalized, content: file.content };
    });
    if (signal.aborted) throw new Error("runner startup cancelled");

    // Vercel allocates 2048 MiB per vCPU; memory is not an independent SDK option.
    // Never rely on SDK defaults: persistence defaults on and outbound network defaults to allow-all.
    const sandbox = await this.options.sdk.create({
      image: this.options.image,
      timeout: request.resources.timeoutSeconds * 1000,
      persistent: false,
      networkPolicy: "deny-all",
      resources: { vcpus },
      signal
    });

    let disposed = false;
    let execution: Promise<IsolatedRunnerResult> | undefined;
    let stopPromise: Promise<void> | undefined;
    const stop = () => {
      if (!stopPromise) {
        stopPromise = sandbox.stop().then(() => undefined).catch(error => {
          stopPromise = undefined;
          throw error;
        });
      }
      return stopPromise;
    };

    try {
      if (signal.aborted) throw new Error("runner startup cancelled");
      await sandbox.writeFiles(upload);
      execution = this.options.executeApprovedCapabilities({ sandbox, request, signal }).then(result => ({
        ...result,
        executionId: sandbox.sandboxId ?? sandbox.name ?? randomUUID()
      }));

      return {
        wait: () => execution!,
        terminate: async () => { await stop(); },
        dispose: async () => {
          if (disposed) return;
          await stop();
          disposed = true;
        }
      };
    } catch (error) {
      try {
        await stop();
      } catch (firstCleanupError) {
        try {
          await stop();
        } catch (secondCleanupError) {
          throw new AggregateError(
            [error, firstCleanupError, secondCleanupError],
            "sandbox startup failed and cleanup retries were unsuccessful"
          );
        }
      }
      throw error;
    }
  }
}

function validateRelativePath(value: string): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 1024 ||
      value.startsWith("/") || value.includes("\\") || value.includes("\0") ||
      /^[a-zA-Z]:/.test(value)) {
    throw new TypeError("unsafe source path");
  }
  const parts = value.split("/");
  if (parts.some(part => part === "" || part === "." || part === "..")) {
    throw new TypeError("unsafe source path");
  }
  return parts.join("/");
}
