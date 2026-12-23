import { spawn, type ChildProcess } from "node:child_process";
import { dirname } from "node:path";

export type EngineCommand =
  | "version"
  | "init"
  | "status"
  | "detect"
  | "validate-config"
  | "plan"
  | "run"
  | "discover-projects"
  | "run-workspaces"
  | "history"
  | "export-report"
  | "inspect-ups"
  | "lint"
  | "inspect-structure";

export interface EngineRunOptions {
  executable: string;
  scriptPath: string;
  command: EngineCommand;
  projectPath: string;
  timeoutMs: number;
  timeoutSeconds?: number;
  upsPath?: string;
  approve?: boolean;
  onOutput?: (stream: "stdout" | "stderr", chunk: string) => void;
  shouldCancel?: () => boolean;
}

export interface EngineRunResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  cancelled: boolean;
  outputLimitExceeded: boolean;
}

const MAX_CAPTURE_CHARS = 1_000_000;
const MAX_TOTAL_OUTPUT_CHARS = 1_000_000;

/**
 * Best-effort process-tree termination for the local engine.
 * POSIX uses a dedicated process group. Windows delegates tree termination to
 * taskkill.exe; a native Job Object would provide a stronger lifetime guarantee.
 */
export function terminateProcessTree(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
    return;
  }

  if (process.platform === "win32") {
    const terminator = spawn(
      "taskkill.exe",
      ["/PID", String(child.pid), "/T", "/F"],
      { windowsHide: true, shell: false, stdio: "ignore" }
    );
    terminator.once("error", () => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    });
    return;
  }

  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // The process may have exited between the state check and the signal.
    }
  }

  // Keep escalation independent of the root child's close event: descendants
  // can outlive the PowerShell host while remaining in its process group.
  const escalation = setTimeout(() => {
    try {
      process.kill(-child.pid!, "SIGKILL");
    } catch {
      // The process group may already have exited.
    }
  }, 1_500);
  escalation.unref();
}

function appendBounded(current: string, chunk: string): string {
  const remaining = MAX_CAPTURE_CHARS - current.length;
  if (remaining <= 0) return current;
  return current + chunk.slice(0, remaining);
}

/** Computes the accepted prefix while enforcing one shared stdout/stderr budget. */
export function takeOutputBudget(remainingChars: number, chunk: string): { accepted: string; exceeded: boolean } {
  const acceptedLength = Math.max(0, Math.min(chunk.length, remainingChars));
  return { accepted: chunk.slice(0, acceptedLength), exceeded: acceptedLength < chunk.length };
}

/** Build an argument vector without shell interpolation. */
export function buildEngineArgs(
  scriptPath: string,
  command: EngineCommand,
  projectPath: string,
  approve = false,
  timeoutSeconds = 600,
  upsPath?: string
): string[] {
  const args = [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-File",
    scriptPath,
    command,
    "-ProjectPath",
    projectPath
  ];

  if (command === "inspect-ups" && upsPath) args.push("-UpsPath", upsPath);

  if (command === "run" || command === "run-workspaces" || command === "lint") {
    args.push("-TimeoutSeconds", String(Math.min(86400, Math.max(1, Math.floor(timeoutSeconds)))));
    if (approve) args.push("-Approve");
  }

  return args;
}

/**
 * Runs the existing PowerShell engine as a child process.
 * The caller must obtain explicit user approval before setting approve=true.
 */
export function runEngineCommand(options: EngineRunOptions): Promise<EngineRunResult> {
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;
    let cancelled = false;
    let outputLimitExceeded = false;
    let totalOutputChars = 0;
    let terminationRequested = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let cancellationPoll: ReturnType<typeof setInterval> | undefined;

    const child = spawn(
      options.executable,
      buildEngineArgs(
        options.scriptPath,
        options.command,
        options.projectPath,
        options.approve ?? false,
        options.timeoutSeconds ?? 600,
        options.upsPath
      ),
      {
        cwd: dirname(options.scriptPath),
        windowsHide: true,
        shell: false,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"]
      }
    );

    const cleanup = (): void => {
      if (cancellationPoll) clearInterval(cancellationPoll);
      if (timeout) clearTimeout(timeout);
    };

    const finish = (result: EngineRunResult): void => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const fail = (error: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    child.stdout.on("data", (chunk: Buffer | string) => {
      const value = chunk.toString();
      const budget = takeOutputBudget(MAX_TOTAL_OUTPUT_CHARS - totalOutputChars, value);
      if (budget.accepted.length > 0) {
        stdout = appendBounded(stdout, budget.accepted);
        totalOutputChars += budget.accepted.length;
        options.onOutput?.("stdout", budget.accepted);
      }
      if (budget.exceeded) {
        outputLimitExceeded = true;
        if (!terminationRequested) { terminationRequested = true; terminateProcessTree(child); }
      }
    });

    child.stderr.on("data", (chunk: Buffer | string) => {
      const value = chunk.toString();
      const budget = takeOutputBudget(MAX_TOTAL_OUTPUT_CHARS - totalOutputChars, value);
      if (budget.accepted.length > 0) {
        stderr = appendBounded(stderr, budget.accepted);
        totalOutputChars += budget.accepted.length;
        options.onOutput?.("stderr", budget.accepted);
      }
      if (budget.exceeded) {
        outputLimitExceeded = true;
        if (!terminationRequested) { terminationRequested = true; terminateProcessTree(child); }
      }
    });

    child.once("error", (error: Error) => {
      fail(new Error(`Não foi possível iniciar PowerShell (${options.executable}): ${error.message}`));
    });

    child.once("close", (exitCode: number | null) => {
      finish({ exitCode, stdout, stderr, timedOut, cancelled, outputLimitExceeded });
    });

    timeout = setTimeout(() => {
      timedOut = true;
      if (!terminationRequested) { terminationRequested = true; terminateProcessTree(child); }
    }, Math.max(1, options.timeoutMs));

    cancellationPoll = setInterval(() => {
      if (options.shouldCancel?.()) {
        cancelled = true;
        if (!terminationRequested) { terminationRequested = true; terminateProcessTree(child); }
      }
    }, 150);
  });
}
