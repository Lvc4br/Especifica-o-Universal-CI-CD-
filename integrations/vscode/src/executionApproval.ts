import { createHash } from "node:crypto";
import {
  validateApprovalGrant,
  validateExecutionPolicy,
  validateExecutionRequest,
  type ApprovalGrant,
  type ExecutionAction,
  type ExecutionPolicy,
  type ExecutionRequest
} from "@universal-cicd/contracts";

export interface ExecutionApprovalSummary {
  workspaceUri: string;
  adapterId: string;
  adapterVersion: string;
  executableId: string;
  args: string[];
  workingDirectory: string;
  actions: ExecutionAction[];
  timeoutMs: number;
  policyRevision: string;
  runtimeImage?: string;
  isolation?: string;
  workspaceAccess?: string;
  networkAccess?: string;
  secretAccess?: string;
  memoryLimitBytes?: number;
  cpuLimit?: number;
  tmpfsLimitBytes?: number;
  processLimit?: number;
}

export type ExecutionApprovalPrompt = (
  summary: ExecutionApprovalSummary
) => Promise<boolean>;

export interface ApprovalGrantStore {
  save(grant: ApprovalGrant): void;
  /** Atomically returns and removes a grant, preventing a second use. */
  take(grantId: string): ApprovalGrant | undefined;
}

export interface ExecutionApprovalBrokerOptions {
  prompt: ExecutionApprovalPrompt;
  store?: ApprovalGrantStore;
  now?: () => Date;
  createGrantId: () => string;
  grantTtlMs?: number;
  approvalContext?: Pick<ExecutionApprovalSummary,
    "runtimeImage" | "isolation" | "workspaceAccess" | "networkAccess" | "secretAccess" |
    "memoryLimitBytes" | "cpuLimit" | "tmpfsLimitBytes" | "processLimit">;
}

export type ExecutionApprovalResult =
  | { status: "approved"; grant: ApprovalGrant }
  | { status: "denied" }
  | { status: "not-required"; grant: ApprovalGrant };

export interface GrantConsumptionResult {
  authorized: boolean;
  reason?: "missing" | "invalid" | "expired" | "request-mismatch" | "policy-mismatch";
}

/** In-memory single-use grants are intentionally lost when the host restarts. */
export class InMemoryApprovalGrantStore implements ApprovalGrantStore {
  private readonly grants = new Map<string, ApprovalGrant>();

  save(grant: ApprovalGrant): void {
    if (this.grants.has(grant.grantId)) {
      throw new Error("Approval grant ID already exists");
    }
    this.grants.set(grant.grantId, cloneGrant(grant));
  }

  take(grantId: string): ApprovalGrant | undefined {
    const grant = this.grants.get(grantId);
    this.grants.delete(grantId);
    return grant ? cloneGrant(grant) : undefined;
  }

  get size(): number {
    return this.grants.size;
  }
}

/**
 * Trusted-host approval broker. It binds a modal/user decision to the exact
 * request, workspace, adapter, actions and policy revision. Grants are
 * single-use, short-lived, in-memory and never transferable to another request.
 */
export class ExecutionApprovalBroker {
  private readonly store: ApprovalGrantStore;
  private readonly now: () => Date;
  private readonly grantTtlMs: number;

  constructor(private readonly options: ExecutionApprovalBrokerOptions) {
    this.store = options.store ?? new InMemoryApprovalGrantStore();
    this.now = options.now ?? (() => new Date());
    this.grantTtlMs = options.grantTtlMs ?? 60_000;
    if (!Number.isSafeInteger(this.grantTtlMs) ||
        this.grantTtlMs < 1_000 || this.grantTtlMs > 300_000) {
      throw new TypeError("grantTtlMs must be between 1000 and 300000");
    }
    if (typeof options.prompt !== "function" ||
        typeof options.createGrantId !== "function") {
      throw new TypeError("approval prompt and grant ID factory are required");
    }
  }

  async requestApproval(
    request: ExecutionRequest,
    policy: ExecutionPolicy
  ): Promise<ExecutionApprovalResult> {
    assertRequestAllowed(request, policy);
    const requiresApproval = request.action.some(action =>
      policy.requireApprovalFor.includes(action) || action === "tool-execution"
    );
    if (requiresApproval) {
      const approved = await this.options.prompt({
        ...toApprovalSummary(request),
        ...this.options.approvalContext
      });
      if (!approved) return { status: "denied" };
    }

    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw new TypeError("Approval clock returned an invalid date");
    }
    const grant: ApprovalGrant = {
      grantId: this.options.createGrantId(),
      protocolVersion: "1",
      requestDigest: digestExecutionRequest(request),
      workspaceIdentityDigest: request.workspace.identityDigest,
      adapterId: request.adapter.id,
      adapterVersion: request.adapter.version,
      action: [...request.action],
      policyRevision: policy.revision,
      approvedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.grantTtlMs).toISOString(),
      usage: "single",
      issuer: "trusted-host"
    };
    const validation = validateApprovalGrant(grant);
    if (!validation.valid) {
      throw new TypeError("Host generated an invalid approval grant: " +
        validation.issues.map(issue => issue.code).join(", "));
    }
    this.store.save(grant);
    return requiresApproval
      ? { status: "approved", grant }
      : { status: "not-required", grant };
  }

  /**
   * Consume before checking bindings. Any attempted use burns the grant,
   * including a mismatched or expired attempt.
   */
  consumeGrant(
    grantId: string,
    request: ExecutionRequest,
    currentPolicy: ExecutionPolicy
  ): GrantConsumptionResult {
    const grant = this.store.take(grantId);
    if (!grant) return { authorized: false, reason: "missing" };

    const grantValidation = validateApprovalGrant(grant);
    const requestValidation = validateExecutionRequest(request);
    const policyValidation = validateExecutionPolicy(currentPolicy);
    if (!grantValidation.valid || !requestValidation.valid || !policyValidation.valid) {
      return { authorized: false, reason: "invalid" };
    }

    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
      return { authorized: false, reason: "invalid" };
    }
    const approvedAt = Date.parse(grant.approvedAt);
    const expiresAt = Date.parse(grant.expiresAt);
    if (now.getTime() < approvedAt || now.getTime() >= expiresAt) {
      return { authorized: false, reason: "expired" };
    }

    if (grant.requestDigest !== digestExecutionRequest(request) ||
        grant.workspaceIdentityDigest !== request.workspace.identityDigest ||
        grant.adapterId !== request.adapter.id ||
        grant.adapterVersion !== request.adapter.version ||
        !sameActions(grant.action, request.action)) {
      return { authorized: false, reason: "request-mismatch" };
    }

    if (grant.policyRevision !== currentPolicy.revision ||
        request.policyRevision !== currentPolicy.revision ||
        !currentPolicy.allowedAdapterIds.includes(request.adapter.id) ||
        request.action.some(action => !currentPolicy.allowedActions.includes(action))) {
      return { authorized: false, reason: "policy-mismatch" };
    }

    return { authorized: true };
  }
}

export function digestExecutionRequest(request: ExecutionRequest): string {
  const validation = validateExecutionRequest(request);
  if (!validation.valid) {
    throw new TypeError("Cannot digest an invalid execution request");
  }
  return createHash("sha256").update(stableSerialize(request)).digest("hex");
}

function assertRequestAllowed(request: ExecutionRequest, policy: ExecutionPolicy): void {
  const requestValidation = validateExecutionRequest(request);
  if (!requestValidation.valid) {
    throw new TypeError("Execution request is invalid: " +
      requestValidation.issues.map(issue => issue.code).join(", "));
  }
  const policyValidation = validateExecutionPolicy(policy);
  if (!policyValidation.valid) {
    throw new TypeError("Execution policy is invalid: " +
      policyValidation.issues.map(issue => issue.code).join(", "));
  }
  if (request.policyRevision !== policy.revision ||
      !policy.allowedAdapterIds.includes(request.adapter.id) ||
      request.action.some(action => !policy.allowedActions.includes(action))) {
    throw new Error("Execution request is denied by the current policy");
  }
}

function toApprovalSummary(request: ExecutionRequest): ExecutionApprovalSummary {
  return {
    workspaceUri: request.workspace.canonicalUri,
    adapterId: request.adapter.id,
    adapterVersion: request.adapter.version,
    executableId: request.invocation.executableId,
    args: [...request.invocation.args],
    workingDirectory: request.invocation.workingDirectory,
    actions: [...request.action],
    timeoutMs: request.limits.timeoutMs,
    policyRevision: request.policyRevision
  };
}

function sameActions(left: readonly ExecutionAction[], right: readonly ExecutionAction[]): boolean {
  return left.length === right.length &&
    [...left].sort().every((action, index) => action === [...right].sort()[index]);
}

function stableSerialize(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    const serialized = JSON.stringify(value);
    if (typeof serialized !== "string") throw new TypeError("Execution request contains a non-JSON value");
    return serialized;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Non-finite number in execution request");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(item => stableSerialize(item)).join(",") + "]";
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return "{" + keys.map(key =>
      JSON.stringify(key) + ":" + stableSerialize(record[key])
    ).join(",") + "}";
  }
  throw new TypeError("Execution request contains a non-JSON value");
}

function cloneGrant(grant: ApprovalGrant): ApprovalGrant {
  return {
    ...grant,
    action: [...grant.action]
  };
}
