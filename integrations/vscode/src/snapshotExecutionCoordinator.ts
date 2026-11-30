import {
  validateExecutionPolicy,
  validateExecutionReceipt,
  validateExecutionRequestV2,
  type ExecutionPolicy,
  type ExecutionReceipt,
  type ExecutionRequestV2
} from "@universal-cicd/contracts";
import type { SnapshotExecutionApprovalBroker } from "./snapshotExecutionApproval";
import type { SnapshotExecutionLease, WorkspaceSnapshotRegistry } from "./workspaceSnapshotRegistry";
import type { IsolatedExecutionProviderCapabilities } from "./executionCoordinator";
import { canonicalizeExecutionValue, createExecutionRequestV2Digest } from "./executionAuthorization";

export interface SnapshotBoundExecutionProvider {
  capabilities: IsolatedExecutionProviderCapabilities;
  execute(input: {
    request: ExecutionRequestV2;
    grantId: string;
    snapshot: SnapshotExecutionLease;
  }): Promise<ExecutionReceipt>;
}

export type SnapshotCoordinatorResult =
  | { status: "completed"; receipt: ExecutionReceipt }
  | { status: "blocked"; reason: string };

/**
 * V2 coordinator prototype. It consumes the V2 grant, acquires the exact
 * single-use snapshot lease, and passes only that host-owned lease to a
 * snapshot-aware provider. It is not wired into the production V1 command.
 */
export class SnapshotExecutionCoordinator {
  private readonly capabilities: IsolatedExecutionProviderCapabilities;

  constructor(
    private readonly approvalBroker: SnapshotExecutionApprovalBroker,
    private readonly registry: WorkspaceSnapshotRegistry,
    private readonly provider: SnapshotBoundExecutionProvider
  ) {
    if (!provider || typeof provider.execute !== "function" ||
        !provider.capabilities || typeof provider.capabilities !== "object") {
      throw new TypeError("A snapshot-bound execution provider is required");
    }
    this.capabilities = Object.freeze({ ...provider.capabilities });
  }

  async executeApproved(
    request: ExecutionRequestV2,
    policy: ExecutionPolicy,
    grantId: string
  ): Promise<SnapshotCoordinatorResult> {
    let approvedRequest: ExecutionRequestV2;
    let approvedPolicy: ExecutionPolicy;
    try {
      approvedRequest = deepFreeze(JSON.parse(canonicalizeExecutionValue(request)) as ExecutionRequestV2);
      approvedPolicy = deepFreeze(JSON.parse(canonicalizeExecutionValue(policy)) as ExecutionPolicy);
    } catch {
      return { status: "blocked", reason: "invalid-v2-request-or-policy" };
    }
    const requestValidation = validateExecutionRequestV2(approvedRequest);
    const policyValidation = validateExecutionPolicy(approvedPolicy);
    if (!requestValidation.valid || !policyValidation.valid) {
      return { status: "blocked", reason: "invalid-v2-request-or-policy" };
    }
    if (approvedRequest.policyRevision !== approvedPolicy.revision ||
        !approvedPolicy.allowedAdapterIds.includes(approvedRequest.adapter.id) ||
        approvedRequest.action.some(action => !approvedPolicy.allowedActions.includes(action))) {
      return { status: "blocked", reason: "policy-denied" };
    }
    const capabilityIssue = validateSnapshotProviderCapabilities(
      this.capabilities,
      approvedRequest.limits.maxProcesses
    );
    if (capabilityIssue) return { status: "blocked", reason: capabilityIssue };

    const consumption = this.approvalBroker.consumeGrant(grantId, approvedRequest, approvedPolicy);
    if (!consumption.authorized) return { status: "blocked", reason: "approval-" + consumption.reason };

    const requestDigest = createExecutionRequestV2Digest(approvedRequest);
    let lease: SnapshotExecutionLease;
    try {
      lease = await this.registry.acquire(
        approvedRequest.snapshot.snapshotId,
        requestDigest,
        grantId,
        {
          workspaceIdentityDigest: approvedRequest.workspace.identityDigest,
          adapterId: approvedRequest.adapter.id,
          adapterVersion: approvedRequest.adapter.version,
          catalogDigest: approvedRequest.adapter.catalogDigest
        }
      );
    } catch {
      return { status: "blocked", reason: "snapshot-lease-unavailable" };
    }

    try {
      // Re-check integrity immediately before handing the lease to the provider.
      await lease.verify();
      const receipt = await this.provider.execute({ request: approvedRequest, grantId, snapshot: lease });
      await lease.verify();
      validateSnapshotReceipt(receipt, approvedRequest, approvedPolicy, grantId, requestDigest);
      await lease.finish();
      return { status: "completed", receipt };
    } catch (error) {
      await lease.fail().catch(() => undefined);
      throw error;
    }
  }
}


function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as unknown as Record<string, unknown>)) deepFreeze(child);
  }
  return value;
}

function validateSnapshotProviderCapabilities(
  capabilities: IsolatedExecutionProviderCapabilities,
  requestedProcesses: number
): string | undefined {
  if (capabilities.isolation !== "ephemeral") return "provider-not-ephemeral";
  if (capabilities.workspaceAccess !== "read-only" && capabilities.workspaceAccess !== "copy-on-write") return "provider-workspace-isolation-required";
  if (capabilities.networkAccess !== "disabled") return "provider-network-must-be-disabled";
  if (capabilities.secretAccess !== "disabled") return "provider-workspace-files-may-expose-secrets";
  if (capabilities.hostFilesystemAccess !== "disabled") return "provider-host-filesystem-must-be-disabled";
  if (capabilities.timeoutEnforced !== true) return "provider-timeout-enforcement-required";
  if (capabilities.outputCapsEnforced !== true) return "provider-output-caps-required";
  if (capabilities.cleanupGuaranteed !== true) return "provider-cleanup-required";
  if (!Number.isSafeInteger(capabilities.maxProcesses) || capabilities.maxProcesses < requestedProcesses) return "provider-process-limit-insufficient";
  return undefined;
}

function validateSnapshotReceipt(
  receipt: ExecutionReceipt,
  request: ExecutionRequestV2,
  policy: ExecutionPolicy,
  grantId: string,
  requestDigest: string
): void {
  const validation = validateExecutionReceipt(receipt);
  if (!validation.valid) throw new TypeError("Snapshot provider returned an invalid receipt: " +
    validation.issues.map(issue => issue.code).join(", "));
  if (receipt.requestDigest !== requestDigest ||
      receipt.workspaceIdentityDigest !== request.workspace.identityDigest ||
      receipt.adapterId !== request.adapter.id ||
      receipt.adapterVersion !== request.adapter.version ||
      receipt.policyRevision !== policy.revision ||
      receipt.grantId !== grantId) {
    throw new Error("Snapshot execution receipt does not match the approved V2 request");
  }
  const startedAt = Date.parse(receipt.startedAt);
  const completedAt = Date.parse(receipt.completedAt);
  const requestedAt = Date.parse(request.createdAt);
  if (startedAt < requestedAt || completedAt - startedAt > request.limits.timeoutMs) {
    throw new Error("Snapshot provider violated request timing limits");
  }
  if (receipt.stdout.bytes > request.limits.maxStdoutBytes ||
      receipt.stderr.bytes > request.limits.maxStderrBytes) {
    throw new Error("Snapshot provider exceeded output byte limits");
  }
  if (receipt.outcome === "succeeded" && receipt.exitCode !== 0) {
    throw new Error("Successful snapshot receipt must have exit code zero");
  }
}
