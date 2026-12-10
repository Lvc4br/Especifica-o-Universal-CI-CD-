import type {
  VercelSandboxCommandResult,
  VercelSandboxCreateOptions,
  VercelSandboxSdk,
  VercelSandboxSession
} from "./vercel-sandbox-provider.js";

/**
 * Structural subset of @vercel/sandbox v5 used by the production adapter.
 * The application composition root passes the SDK's Sandbox class:
 *
 *   import { Sandbox } from "@vercel/sandbox";
 *   const sdk = createVercelSandboxSdkAdapter(Sandbox);
 *
 * Keeping the SDK as an optional peer avoids loading provider credentials or
 * SDK runtime code in deployments that do not enable remote execution.
 */
export interface VercelSandboxSdkInstance {
  readonly name: string;
  readonly persistent: boolean;
  writeFiles(
    files: Array<{ path: string; content: Uint8Array }>,
    options?: { signal?: AbortSignal }
  ): Promise<void>;
  runCommand(options: {
    cmd: string;
    args?: string[];
    cwd?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
  }): Promise<{
    exitCode: number;
    stdout(): Promise<string>;
    stderr(): Promise<string>;
  }>;
  stop(): Promise<unknown>;
  delete(options?: { deleteOrphanSnapshots?: boolean; signal?: AbortSignal }): Promise<void>;
}

export interface VercelSandboxSdkApi {
  create(options: VercelSandboxCreateOptions & { signal?: AbortSignal }): Promise<VercelSandboxSdkInstance>;
}

/** Binds the provider contract to the real @vercel/sandbox Sandbox static API. */
export function createVercelSandboxSdkAdapter(api: VercelSandboxSdkApi): VercelSandboxSdk {
  if (!api || typeof api.create !== "function") {
    throw new TypeError("@vercel/sandbox Sandbox API with create() is required");
  }

  return {
    async create(options) {
      const sandbox = await api.create(options);
      if (!sandbox || typeof sandbox.name !== "string" || sandbox.name.length === 0 ||
          sandbox.persistent !== false ||
          typeof sandbox.writeFiles !== "function" ||
          typeof sandbox.runCommand !== "function" ||
          typeof sandbox.stop !== "function" ||
          typeof sandbox.delete !== "function") {
        const compatibilityError = new TypeError("Vercel Sandbox SDK returned an incompatible or persistent sandbox");
        if (sandbox && typeof sandbox.delete === "function") {
          try {
            await sandbox.delete({ deleteOrphanSnapshots: true });
          } catch (cleanupError) {
            throw new AggregateError([compatibilityError, cleanupError], "incompatible Vercel Sandbox session could not be deleted");
          }
        } else if (sandbox && typeof sandbox.stop === "function") {
          try {
            await sandbox.stop();
          } catch (cleanupError) {
            throw new AggregateError([compatibilityError, cleanupError], "incompatible Vercel Sandbox session could not be stopped");
          }
        }
        throw compatibilityError;
      }

      const session: VercelSandboxSession = {
        sandboxId: sandbox.name,
        name: sandbox.name,
        async writeFiles(files) {
          await sandbox.writeFiles(files, options.signal ? { signal: options.signal } : undefined);
        },
        async runCommand(command, args = [], commandOptions = {}) {
          const result = await sandbox.runCommand({
            cmd: command,
            args,
            ...(commandOptions.cwd ? { cwd: commandOptions.cwd } : {}),
            ...(commandOptions.timeoutMs ? { timeoutMs: commandOptions.timeoutMs } : {}),
            ...(commandOptions.signal ? { signal: commandOptions.signal } : {})
          });
          const normalized: VercelSandboxCommandResult = {
            exitCode: result.exitCode,
            stdout: () => result.stdout(),
            stderr: () => result.stderr()
          };
          return normalized;
        },
        // Delete the sandbox, not merely stop its current session. This removes\n        // sandbox metadata and requests orphan-snapshot cleanup as well.\n        stop: () => sandbox.delete({ deleteOrphanSnapshots: true })
      };
      return session;
    }
  };
}
