import { createHash, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  validateExecutionPolicy,
  validateExecutionRequest,
  validateWorkflowGraph,
  type ExecutionPolicy,
  type ExecutionRequest
} from "@universal-cicd/contracts";
import { canonicalizeExecutionValue } from "./executionAuthorization.js";

export interface TrustedWorkflowStep {
  id: string;
  timeoutSeconds?: number;
  run: Record<string, unknown>;
}
interface WorkflowJob {
  steps: TrustedWorkflowStep[];
  timeoutSeconds?: number;
}
interface WorkflowGraph {
  version: "1";
  name: string;
  jobs: Record<string, WorkflowJob>;
}
export interface TrustedAdapterInvocation {
  executableId: string;
  args: string[];
  workingDirectory: string;
  environmentKeys: string[];
}
export interface TrustedExecutionAdapter {
  readonly id: string;
  readonly version: string;
  readonly catalogDigest: string;
  readonly displayName: string;
  readonly effectsKnown: boolean;
  readonly knownSideEffects: readonly string[];
  readonly mayRunProjectCode: boolean;
  /** Host-owned adapter code builds argv; graph run.executable/args/env are never forwarded. */
  buildInvocation(step: Readonly<TrustedWorkflowStep>, workspaceRoot: string): Promise<TrustedAdapterInvocation>;
}
export interface TrustedExecutionRequestBuilderInput {
  graph: unknown;
  jobId: string;
  stepId: string;
  canonicalWorkspaceUri: string;
  workspaceRoot: string;
  workspaceIdentityDigest: string;
  policy: ExecutionPolicy;
  policyRevision: string;
  resolveAdapter(step: Readonly<TrustedWorkflowStep>, workspaceRoot: string): Promise<TrustedExecutionAdapter | undefined> | TrustedExecutionAdapter | undefined;
  now?: () => Date;
}
export interface TrustedExecutionRequestBuildResult {
  request: ExecutionRequest;
  requestDigest: string;
  approval: {
    adapterDisplayName: string;
    effectsKnown: boolean;
    knownSideEffects: string[];
    mayRunProjectCode: boolean;
  };
}

/**
 * Host-only request builder. The workspace graph is untrusted input; all
 * executable identity and argument construction come from trusted adapter code.
 * This creates an authorization request only: it never launches a process.
 */
export async function buildTrustedExecutionRequest(
  input: TrustedExecutionRequestBuilderInput
): Promise<TrustedExecutionRequestBuildResult> {
  const graphSnapshot = deepFreeze(JSON.parse(canonicalizeExecutionValue(input.graph))) as WorkflowGraph;
  const policySnapshot = deepFreeze(JSON.parse(canonicalizeExecutionValue(input.policy))) as ExecutionPolicy;
  const graphValidation = validateWorkflowGraph(graphSnapshot);
  if (!graphValidation.valid) {
    throw new TypeError("Workflow Graph is invalid: " + graphValidation.issues.map(issue => issue.code).join(", "));
  }
  const policyValidation = validateExecutionPolicy(policySnapshot);
  if (!policyValidation.valid || policySnapshot.revision !== input.policyRevision) {
    throw new TypeError("Host execution policy is invalid or stale.");
  }
  if (policySnapshot.defaultEffect !== "deny" || policySnapshot.allowNetwork ||
      policySnapshot.allowSecrets || policySnapshot.allowWorkspaceWrites ||
      !policySnapshot.allowedActions.includes("tool-execution") ||
      !policySnapshot.allowedActions.includes("read-only") ||
      !policySnapshot.requireApprovalFor.includes("tool-execution")) {
    throw new Error("Host policy does not permit the protocol v1 execution request profile.");
  }
  if (!/^[a-f0-9]{64}$/i.test(input.workspaceIdentityDigest)) {
    throw new TypeError("workspaceIdentityDigest must be a SHA-256 digest.");
  }
  if (typeof input.canonicalWorkspaceUri !== "string" ||
      input.canonicalWorkspaceUri.length < 1 || input.canonicalWorkspaceUri.length > 2048) {
    throw new TypeError("canonicalWorkspaceUri is invalid.");
  }

  const graph = graphSnapshot;
  const job = graph.jobs[input.jobId];
  if (!job) throw new Error("Selected job does not exist in the validated graph.");
  const allMatches = Object.entries(graph.jobs).flatMap(([jobId, candidate]) =>
    candidate.steps.filter(step => step.id === input.stepId).map(step => ({ jobId, step }))
  );
  if (allMatches.length !== 1 || allMatches[0].jobId !== input.jobId) {
    throw new Error("The selected step ID must resolve to exactly one step in the entire graph and selected job.");
  }
  const step = allMatches[0].step;
  const workspaceRoot = await realpath(input.workspaceRoot);
  if (!(await stat(workspaceRoot)).isDirectory()) throw new TypeError("Workspace root must be a directory.");
  const adapter = await input.resolveAdapter(step, workspaceRoot);
  if (!adapter) throw new Error("No unique enabled trusted catalog adapter resolves the selected step.");
  if (!policySnapshot.allowedAdapterIds.includes(adapter.id)) {
    throw new Error("The resolved adapter is not allowed by host policy.");
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(adapter.id) ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(adapter.version) ||
      !/^[a-f0-9]{64}$/i.test(adapter.catalogDigest) ||
      typeof adapter.displayName !== "string" || !adapter.displayName.trim() || adapter.displayName.length > 120 ||
      typeof adapter.effectsKnown !== "boolean" ||
      !Array.isArray(adapter.knownSideEffects) || adapter.knownSideEffects.length > 20 ||
      !adapter.knownSideEffects.every(effect => typeof effect === "string" && effect.length <= 200) ||
      typeof adapter.mayRunProjectCode !== "boolean") {
    throw new TypeError("Trusted adapter metadata is malformed.");
  }

  const invocation = await adapter.buildInvocation(step, workspaceRoot);
  if (!invocation || typeof invocation.executableId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(invocation.executableId) ||
      !Array.isArray(invocation.args) ||
      !invocation.args.every(arg => typeof arg === "string" && arg.length <= 4096 && !/[\u0000]/.test(arg)) ||
      invocation.args.length > 256 ||
      !Array.isArray(invocation.environmentKeys) ||
      !invocation.environmentKeys.every(key => typeof key === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) ||
      new Set(invocation.environmentKeys).size !== invocation.environmentKeys.length) {
    throw new TypeError("Trusted adapter returned an invalid invocation.");
  }
  if (invocation.environmentKeys.some(key => !policySnapshot.allowedEnvironmentKeys.includes(key) || isSensitiveEnvironmentKey(key))) {
    throw new Error("Trusted adapter requested an environment key outside host policy.");
  }

  const workingDirectory = await realpath(invocation.workingDirectory);
  if (!(await stat(workingDirectory)).isDirectory()) throw new TypeError("Adapter working directory must exist.");
  const relative = path.relative(workspaceRoot, workingDirectory);
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
    throw new Error("Adapter working directory escapes the physical workspace root.");
  }

  const now = (input.now ?? (() => new Date()))();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError("Invalid request timestamp.");
  const timeoutSeconds = step.timeoutSeconds ?? job.timeoutSeconds ?? 900;
  const timeoutMs = Math.min(timeoutSeconds * 1_000, policySnapshot.maxTimeoutMs);
  const request: ExecutionRequest = {
    protocolVersion: "1",
    requestId: randomUUID(),
    createdAt: now.toISOString(),
    workspace: {
      canonicalUri: input.canonicalWorkspaceUri,
      identityDigest: input.workspaceIdentityDigest.toLowerCase()
    },
    source: {
      format: "universal-workflow-graph",
      version: "1",
      documentDigest: createHash("sha256").update(canonicalizeExecutionValue(graph), "utf8").digest("hex"),
      jobId: input.jobId,
      stepId: input.stepId
    },
    adapter: {
      id: adapter.id,
      version: adapter.version,
      catalogDigest: adapter.catalogDigest.toLowerCase()
    },
    invocation: {
      executableId: invocation.executableId,
      args: [...invocation.args],
      workingDirectory,
      environmentKeys: [...invocation.environmentKeys]
    },
    action: ["read-only", "tool-execution"],
    limits: {
      timeoutMs,
      maxStdoutBytes: policySnapshot.maxStdoutBytes,
      maxStderrBytes: policySnapshot.maxStderrBytes,
      maxProcesses: Math.min(1, policySnapshot.maxProcesses)
    },
    policyRevision: policySnapshot.revision
  };
  const validation = validateExecutionRequest(request);
  if (!validation.valid) {
    throw new TypeError("Trusted execution request failed contract validation: " + validation.issues.map(issue => issue.code).join(", "));
  }
  const digest = createHash("sha256").update(canonicalizeExecutionValue(request), "utf8").digest("hex");
  return {
    request: deepFreeze(request),
    requestDigest: digest,
    approval: {
      adapterDisplayName: adapter.displayName,
      effectsKnown: adapter.effectsKnown,
      knownSideEffects: [...adapter.knownSideEffects],
      mayRunProjectCode: adapter.mayRunProjectCode
    }
  };
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as unknown as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}
function isSensitiveEnvironmentKey(key: string): boolean {
  return /(SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|AUTH|API[_-]?KEY)/i.test(key);
}
