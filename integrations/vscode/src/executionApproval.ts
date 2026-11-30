import { createHash, randomUUID } from "node:crypto";
import {
  validateApprovalGrant,
  validateExecutionRequest,
  type ApprovalGrant,
  type ExecutionRequest
} from "@universal-cicd/contracts";

export interface ExecutionApprovalSummary {
  requestId: string;
  adapterId: string;
  adapterVersion: string;
  executableId: string;
  args: string[];
  workingDirectory: string;
  actions: string[];
  timeoutMs: number;
  maxStdoutBytes: number;
  maxStderrBytes: number;
}

export interface ApprovalGrantIssueOptions {
  /** Must be backed by an explicit trusted-host user confirmation UI. */
  confirm: (summary: ExecutionApprovalSummary) => Promise<boolean>;
  now?: () => Date;
  ttlMs?: number;
}

export interface ApprovalGrantIssueResult {
  approved: boolean;
  grant?: ApprovalGrant;
  requestDigest: string;
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  const record = value as Record<string, unknown>;
  return "{" + Object.keys(record).sort().map(key =>
    JSON.stringify(key) + ":" + canonicalJson(record[key])
  ).join(",") + "}";
}

export function digestExecutionRequest(request: ExecutionRequest): string {
  return createHash("sha256").update(canonicalJson(request), "utf8").digest("hex");
}

/**
 * Issue a short-lived, single-use local grant only after the trusted host's
 * confirmation callback explicitly returns true. This is not enterprise
 * identity authentication and does not authorize or execute a process.
 */
export async function issueExecutionApprovalGrant(
  request: ExecutionRequest,
  options: ApprovalGrantIssueOptions
): Promise<ApprovalGrantIssueResult> {
  const requestValidation = validateExecutionRequest(request);
  if (!requestValidation.valid) {
    throw new TypeError("Execution request is invalid and cannot be approved");
  }
  if (!request.action.includes("tool-execution")) {
    throw new TypeError("Only tool-execution requests can receive this local approval grant");
  }
  if (!options || typeof options.confirm !== "function") {
    throw new TypeError("A trusted-host confirmation callback is required");
  }

  const ttlMs = options.ttlMs ?? 60_000;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 300_000) {
    throw new TypeError("Approval grant TTL must be between 1000 and 300000 milliseconds");
  }
  const now = (options.now ?? (() => new Date()))();
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new TypeError("Approval clock returned an invalid date");
  }

  const requestDigest = digestExecutionRequest(request);
  const summary: ExecutionApprovalSummary = {
    requestId: request.requestId,
    adapterId: request.adapter.id,
    adapterVersion: request.adapter.version,
    executableId: request.invocation.executableId,
    args: [...request.invocation.args],
    workingDirectory: request.invocation.workingDirectory,
    actions: [...request.action],
    timeoutMs: request.limits.timeoutMs,
    maxStdoutBytes: request.limits.maxStdoutBytes,
    maxStderrBytes: request.limits.maxStderrBytes
  };
  const approved = await options.confirm(summary);
  if (approved !== true) return { approved: false, requestDigest };

  const approvedAt = now.toISOString();
  const grant: ApprovalGrant = {
    grantId: randomUUID(),
    protocolVersion: "1",
    requestDigest,
    workspaceIdentityDigest: request.workspace.identityDigest,
    adapterId: request.adapter.id,
    adapterVersion: request.adapter.version,
    action: [...request.action],
    policyRevision: request.policyRevision,
    approvedAt,
    expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
    usage: "single",
    issuer: "trusted-host"
  };
  const validation = validateApprovalGrant(grant);
  if (!validation.valid) {
    throw new TypeError("Trusted host generated an invalid approval grant");
  }
  return { approved: true, grant, requestDigest };
}

/**
 * In-memory, one-use grant vault. A grant is removed before its binding is
 * checked so failed attempts cannot be replayed. No durable credential store.
 */
export class InMemoryApprovalGrantVault {
  private readonly grants = new Map<string, ApprovalGrant>();

  constructor(private readonly maxGrants = 500) {
    if (!Number.isSafeInteger(maxGrants) || maxGrants < 1 || maxGrants > 10_000) {
      throw new TypeError("maxGrants must be between 1 and 10000");
    }
  }

  store(grant: ApprovalGrant): void {
    const validation = validateApprovalGrant(grant);
    if (!validation.valid) throw new TypeError("Cannot store an invalid approval grant");
    const lifetime = Date.parse(grant.expiresAt) - Date.parse(grant.approvedAt);
    if (lifetime < 1_000 || lifetime > 300_000) {
      throw new TypeError("Approval grant lifetime is outside the local policy bound");
    }
    if (this.grants.has(grant.grantId)) throw new Error("Approval grant ID already exists");
    if (this.grants.size >= this.maxGrants) throw new Error("Approval grant vault capacity reached");
    this.grants.set(grant.grantId, grant);
  }

  consume(grantId: string, request: ExecutionRequest, now = new Date()): ApprovalGrant | undefined {
    const grant = this.grants.get(grantId);
    if (!grant) return undefined;
    this.grants.delete(grantId);

    if (!(now instanceof Date) || !Number.isFinite(now.getTime()) ||
        !validateExecutionRequest(request).valid ||
        !validateApprovalGrant(grant).valid ||
        Date.parse(grant.expiresAt) <= now.getTime() ||
        Date.parse(grant.approvedAt) > now.getTime()) {
      return undefined;
    }

    const matches =
      grant.requestDigest === digestExecutionRequest(request) &&
      grant.workspaceIdentityDigest === request.workspace.identityDigest &&
      grant.adapterId === request.adapter.id &&
      grant.adapterVersion === request.adapter.version &&
      grant.policyRevision === request.policyRevision &&
      grant.action.length === request.action.length &&
      grant.action.every((action, index) => action === request.action[index]);
    return matches ? grant : undefined;
  }

  clear(): void {
    this.grants.clear();
  }

  get size(): number {
    return this.grants.size;
  }
}
