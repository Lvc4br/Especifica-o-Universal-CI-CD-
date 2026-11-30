import {
  validateApprovalGrantV2,
  validateExecutionPolicy,
  validateExecutionRequestV2,
  type ApprovalGrantV2,
  type ExecutionPolicy,
  type ExecutionRequestV2
} from "@universal-cicd/contracts";
import { canonicalizeExecutionValue, createExecutionRequestV2Digest } from "./executionAuthorization";

export interface SnapshotApprovalSummary {
  workspaceUri: string;
  adapterId: string;
  adapterVersion: string;
  executableId: string;
  args: string[];
  workingDirectory: string;
  actions: string[];
  policyRevision: string;
  timeoutMs: number;
  maxProcesses: number;
  snapshotId: string;
  manifestDigest: string;
  fileCount: number;
  totalBytes: number;
}

export interface SnapshotApprovalBrokerOptions {
  prompt(summary: SnapshotApprovalSummary): Promise<boolean>;
  createGrantId(): string;
  now?: () => Date;
  grantTtlMs?: number;
}

export type SnapshotApprovalResult =
  | { status: "approved"; grant: ApprovalGrantV2 }
  | { status: "denied" };

export type SnapshotGrantConsumption =
  | { authorized: true }
  | { authorized: false; reason: "missing" | "invalid" | "expired" | "request-mismatch" | "policy-mismatch" };

/**
 * Separate V2 approval broker. It binds the exact snapshot reference to a
 * single-use trusted-host grant; it is not yet connected to the V1 orchestrator.
 */
export class SnapshotExecutionApprovalBroker {
  private readonly grants = new Map<string, ApprovalGrantV2>();
  private readonly now: () => Date;
  private readonly ttlMs: number;

  constructor(private readonly options: SnapshotApprovalBrokerOptions) {
    this.now = options.now ?? (() => new Date());
    this.ttlMs = options.grantTtlMs ?? 60_000;
    if (typeof options.prompt !== "function" || typeof options.createGrantId !== "function") {
      throw new TypeError("Snapshot approval prompt and grant ID factory are required");
    }
    if (!Number.isSafeInteger(this.ttlMs) || this.ttlMs < 1_000 || this.ttlMs > 300_000) {
      throw new TypeError("Snapshot grant TTL must be between 1000 and 300000 ms");
    }
  }

  async requestApproval(
    request: ExecutionRequestV2,
    policy: ExecutionPolicy
  ): Promise<SnapshotApprovalResult> {
    const approvedRequest = JSON.parse(canonicalizeExecutionValue(request)) as ExecutionRequestV2;
    const approvedPolicy = JSON.parse(canonicalizeExecutionValue(policy)) as ExecutionPolicy;
    const requestCanonical = canonicalizeExecutionValue(approvedRequest);
    const policyCanonical = canonicalizeExecutionValue(approvedPolicy);
    assertAllowed(approvedRequest, approvedPolicy);
    const requestDigest = createExecutionRequestV2Digest(approvedRequest);
    const summary: SnapshotApprovalSummary = Object.freeze({
      workspaceUri: approvedRequest.workspace.canonicalUri,
      adapterId: approvedRequest.adapter.id,
      adapterVersion: approvedRequest.adapter.version,
      executableId: approvedRequest.invocation.executableId,
      args: Object.freeze([...approvedRequest.invocation.args]) as unknown as string[],
      workingDirectory: approvedRequest.invocation.workingDirectory,
      actions: Object.freeze([...approvedRequest.action]) as unknown as string[],
      policyRevision: approvedRequest.policyRevision,
      timeoutMs: approvedRequest.limits.timeoutMs,
      maxProcesses: approvedRequest.limits.maxProcesses,
      snapshotId: approvedRequest.snapshot.snapshotId,
      manifestDigest: approvedRequest.snapshot.manifestDigest,
      fileCount: approvedRequest.snapshot.fileCount,
      totalBytes: approvedRequest.snapshot.totalBytes
    });
    if (!await this.options.prompt(summary)) return { status: "denied" };

    // The user approved the immutable preview, not a mutable caller-owned object.
    if (canonicalizeExecutionValue(request) !== requestCanonical ||
        canonicalizeExecutionValue(policy) !== policyCanonical) {
      throw new Error("V2 request or policy changed while approval was pending");
    }
    assertAllowed(approvedRequest, approvedPolicy);
    const now = this.now();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new TypeError("Approval clock is invalid");
    const grant: ApprovalGrantV2 = Object.freeze({
      grantId: this.options.createGrantId(),
      protocolVersion: "2",
      requestDigest,
      workspaceIdentityDigest: approvedRequest.workspace.identityDigest,
      adapterId: approvedRequest.adapter.id,
      adapterVersion: approvedRequest.adapter.version,
      action: Object.freeze([...approvedRequest.action]) as unknown as ApprovalGrantV2["action"],
      policyRevision: approvedPolicy.revision,
      approvedAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + this.ttlMs).toISOString(),
      usage: "single",
      issuer: "trusted-host",
      snapshotId: approvedRequest.snapshot.snapshotId,
      manifestDigest: approvedRequest.snapshot.manifestDigest
    });
    const validation = validateApprovalGrantV2(grant);
    if (!validation.valid) throw new TypeError("Host generated an invalid V2 grant: " +
      validation.issues.map(issue => issue.code).join(", "));
    if (this.grants.has(grant.grantId)) throw new Error("V2 approval grant ID already exists");
    this.grants.set(grant.grantId, cloneGrant(grant));
    return { status: "approved", grant };
  }

  /** Consume before validating bindings; all failed attempts burn the grant. */
  consumeGrant(
    grantId: string,
    request: ExecutionRequestV2,
    policy: ExecutionPolicy
  ): SnapshotGrantConsumption {
    const grant = this.grants.get(grantId);
    this.grants.delete(grantId);
    if (!grant) return { authorized: false, reason: "missing" };
    const grantValidation = validateApprovalGrantV2(grant);
    const requestValidation = validateExecutionRequestV2(request);
    const policyValidation = validateExecutionPolicy(policy);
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
    if (grant.requestDigest !== createExecutionRequestV2Digest(request) ||
        grant.workspaceIdentityDigest !== request.workspace.identityDigest ||
        grant.adapterId !== request.adapter.id ||
        grant.adapterVersion !== request.adapter.version ||
        grant.snapshotId !== request.snapshot.snapshotId ||
        grant.manifestDigest !== request.snapshot.manifestDigest ||
        !sameActions(grant.action, request.action)) {
      return { authorized: false, reason: "request-mismatch" };
    }
    if (grant.policyRevision !== policy.revision || request.policyRevision !== policy.revision ||
        !policy.allowedAdapterIds.includes(request.adapter.id) ||
        request.action.some(action => !policy.allowedActions.includes(action))) {
      return { authorized: false, reason: "policy-mismatch" };
    }
    return { authorized: true };
  }

  revokeAll(): void { this.grants.clear(); }
  get pendingCount(): number { return this.grants.size; }
}

function assertAllowed(request: ExecutionRequestV2, policy: ExecutionPolicy): void {
  const requestValidation = validateExecutionRequestV2(request);
  const policyValidation = validateExecutionPolicy(policy);
  if (!requestValidation.valid || !policyValidation.valid) {
    throw new TypeError("Invalid V2 execution request or policy");
  }
  if (request.policyRevision !== policy.revision ||
      !policy.allowedAdapterIds.includes(request.adapter.id) ||
      request.action.some(action => !policy.allowedActions.includes(action)) ||
      !request.action.includes("tool-execution") ||
      request.action.some(action => action !== "tool-execution" && action !== "read-only")) {
    throw new Error("V2 execution request is denied by policy");
  }
}

function sameActions(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length &&
    [...left].sort().every((action, index) => action === [...right].sort()[index]);
}

function cloneGrant(grant: ApprovalGrantV2): ApprovalGrantV2 {
  return { ...grant, action: [...grant.action] };
}
