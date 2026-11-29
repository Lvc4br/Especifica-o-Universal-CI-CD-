import {
  validateExecutionPolicy
} from "@universal-cicd/contracts";
import type {
  ExecutionPolicy,
  ExecutionRequest
} from "@universal-cicd/contracts";
import {
  canonicalizeExecutionValue,
  createExecutionRequestDigest,
  HostApprovalGrantStore
} from "./executionAuthorization";

export type ApprovalChoice = "approve" | "deny" | undefined;
export type ApprovalStatus = "approved" | "denied" | "blocked" | "cancelled";

export interface HostContext {
  workspaceIdentityDigest: string;
  policyRevision: string;
  adapterId: string;
  adapterVersion: string;
  catalogDigest: string;
}

export interface HostConstructedCandidate {
  request: ExecutionRequest;
  adapterDisplayName: string;
  effectsKnown: boolean;
  knownSideEffects: string[];
  mayRunProjectCode: boolean;
}

export interface ApprovalPreview {
  adapter: string;
  adapterId: string;
  adapterVersion: string;
  executableId: string;
  args: string[];
  workingDirectory: string;
  actions: string[];
  policyRevision: string;
  environmentKeys: string[];
  timeoutMs: number;
  maxStdoutBytes: number;
  maxStderrBytes: number;
  maxProcesses: number;
  knownSideEffects: string[];
  warning: string;
}

export interface HostApprovalDependencies {
  grantStore?: HostApprovalGrantStore;
  getPolicy(): ExecutionPolicy;
  getCurrentContext(): HostContext | undefined;
  showModal(preview: ApprovalPreview): Promise<ApprovalChoice>;
}

export interface ApprovalDecision {
  status: ApprovalStatus;
}

function boundedDisplay(value: string, max = 240): string {
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as unknown as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

function snapshotRequest(request: ExecutionRequest): ExecutionRequest {
  return deepFreeze(JSON.parse(canonicalizeExecutionValue(request)) as ExecutionRequest);
}

function matchesContext(request: ExecutionRequest, context: HostContext | undefined): boolean {
  return Boolean(context &&
    context.workspaceIdentityDigest === request.workspace.identityDigest &&
    context.policyRevision === request.policyRevision &&
    context.adapterId === request.adapter.id &&
    context.adapterVersion === request.adapter.version &&
    context.catalogDigest === request.adapter.catalogDigest);
}

function policyAllows(request: ExecutionRequest, policy: ExecutionPolicy): boolean {
  const validation = validateExecutionPolicy(policy);
  if (!validation.valid || request.policyRevision !== policy.revision) return false;
  if (!policy.allowedAdapterIds.includes(request.adapter.id)) return false;
  if (!policy.requireApprovalFor.includes("tool-execution")) return false;
  if (request.action.some(action => !policy.allowedActions.includes(action))) return false;
  if (request.action.some(action => action !== "tool-execution" && action !== "read-only")) return false;
  if (!request.action.includes("tool-execution")) return false;
  if (request.limits.timeoutMs > policy.maxTimeoutMs ||
      request.limits.maxStdoutBytes > policy.maxStdoutBytes ||
      request.limits.maxStderrBytes > policy.maxStderrBytes ||
      request.limits.maxProcesses > policy.maxProcesses) return false;
  if (request.invocation.environmentKeys.some(key =>
      !policy.allowedEnvironmentKeys.includes(key) ||
      /(SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|PRIVATE|AUTH|API[_-]?KEY)/i.test(key))) return false;
  return true;
}

/**
 * Creates the private Extension Host approval boundary.
 * This module intentionally exports no grant ID or issuer operation and never
 * launches a process. HostExecutionCoordinator may compose it with the runner;
 * the runner consumes the matching one-use grant through the shared host store.
 */
export interface HostApprovalService {
  requestApproval(candidate: HostConstructedCandidate): Promise<ApprovalDecision>;
  revokePending(): void;
}

export function createHostApprovalService(dependencies: HostApprovalDependencies): HostApprovalService {
  const grants = dependencies.grantStore ?? new HostApprovalGrantStore();

  return {
    async requestApproval(candidate): Promise<ApprovalDecision> {
      let request: ExecutionRequest;
      let digest: string;
      try {
        if (!candidate || candidate.effectsKnown !== true ||
            typeof candidate.adapterDisplayName !== "string" ||
            !Array.isArray(candidate.knownSideEffects) ||
            !candidate.knownSideEffects.every(effect => typeof effect === "string") ||
            typeof candidate.mayRunProjectCode !== "boolean") return { status: "blocked" };
        request = snapshotRequest(candidate.request);
        digest = createExecutionRequestDigest(request);
      } catch {
        return { status: "blocked" };
      }

      const policy = dependencies.getPolicy();
      let policyDigest: string;
      try { policyDigest = canonicalizeExecutionValue(policy); } catch { return { status: "blocked" }; }
      if (!policyAllows(request, policy) || !matchesContext(request, dependencies.getCurrentContext())) {
        return { status: "blocked" };
      }

      // Execution-critical strings must be displayed losslessly. JSON string literals
      // preserve whitespace/control characters instead of silently changing argv or cwd.
      const previewArgs = request.invocation.args.map(arg => JSON.stringify(arg));
      const previewWorkingDirectory = JSON.stringify(request.invocation.workingDirectory);
      const previewSize = previewArgs.reduce((total, arg) => total + arg.length, previewWorkingDirectory.length);
      if (previewSize > 32_768) return { status: "blocked" };

      const preview: ApprovalPreview = Object.freeze({
        adapter: boundedDisplay(candidate.adapterDisplayName, 120),
        adapterId: boundedDisplay(request.adapter.id, 128),
        adapterVersion: boundedDisplay(request.adapter.version, 64),
        executableId: boundedDisplay(request.invocation.executableId, 128),
        args: Object.freeze(previewArgs) as unknown as string[],
        workingDirectory: previewWorkingDirectory,
        actions: Object.freeze([...request.action]) as unknown as string[],
        policyRevision: boundedDisplay(request.policyRevision, 128),
        environmentKeys: Object.freeze([...request.invocation.environmentKeys]) as unknown as string[],
        timeoutMs: request.limits.timeoutMs,
        maxStdoutBytes: request.limits.maxStdoutBytes,
        maxStderrBytes: request.limits.maxStderrBytes,
        maxProcesses: request.limits.maxProcesses,
        knownSideEffects: Object.freeze(candidate.knownSideEffects.slice(0, 20).map(effect => boundedDisplay(effect, 200))) as unknown as string[],
        warning: candidate.mayRunProjectCode
          ? "This tool may run project-defined lifecycle hooks or arbitrary project code."
          : "An allowlisted tool is not guaranteed to be safe. Approval is consent, not sandboxing."
      });

      let choice: ApprovalChoice;
      try {
        choice = await dependencies.showModal(preview);
      } catch {
        return { status: "cancelled" };
      }
      if (choice === "deny") return { status: "denied" };
      if (choice !== "approve") return { status: "cancelled" };

      // Re-read both policy and host context after the asynchronous user prompt.
      let currentPolicy: ExecutionPolicy;
      let requestStillMatches = false;
      let policyStillMatches = false;
      try {
        currentPolicy = dependencies.getPolicy();
        requestStillMatches = createExecutionRequestDigest(request) === digest &&
          createExecutionRequestDigest(candidate.request) === digest;
        policyStillMatches = canonicalizeExecutionValue(currentPolicy) === policyDigest;
      } catch {
        return { status: "blocked" };
      }
      if (!policyAllows(request, currentPolicy) ||
          currentPolicy.revision !== policy.revision ||
          !policyStillMatches ||
          !requestStillMatches ||
          !matchesContext(request, dependencies.getCurrentContext())) {
        return { status: "blocked" };
      }

      try {
        grants.issueAfterExplicitApproval(request, {
          confirmed: true,
          source: "trusted-host-ui",
          requestDigest: digest
        });
        return { status: "approved" };
      } catch {
        return { status: "blocked" };
      }
    },
    revokePending(): void {
      grants.revokeAll();
    }
  };
}
