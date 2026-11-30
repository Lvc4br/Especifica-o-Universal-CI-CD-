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
import { createExecutionRequestV2Digest } from "./executionAuthorization";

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
  constructor(
    private readonly approvalBroker: SnapshotExecutionApprovalBroker,
    private readonly registry: WorkspaceSnapshotRegistry,
    private readonly provider: SnapshotBoundExecutionProvider
  ) {
    if (!provider || typeof provider.execute !== "function" ||
        !provider.capabilities || typeof provider.capabilities !== "object") {
      throw new TypeError("A snapshot-bound execution provider is required");
    }
  }

  async executeApproved(
    request: ExecutionRequestV2,
    policy: ExecutionPolicy,
    grantId: string
  ): Promise<SnapshotCoordinatorResult> {
    const requestValidation = validateExecutionRequestV2(request);
    const policyValidation = validateExecutionPolicy(policy);
    if (!requestValidation.valid || !policyValidation.valid) {
      return { status: "blocked", reason: "invalid-v2-request-or-policy" };
    }
    if (request.policyRevision !== policy.revision ||
        !policy.allowedAdapterIds.includes(request.adapter.id) ||
        request.action.some(action => !policy.allowedActions.includes(action))) {
      return { status: "blocked", reason: "policy-denied" };
    }
    const capabilityIssue = validateSnapshotProviderCapabilities(
      this.provider.capabilities,
      request.limits.maxProcesses
    );
    if (capabilityIssue) return { status: "blocked", reason: capabilityIssue };

    const consumption = this.approvalBroker.consumeGrant(grantId, request, policy);
    if (!consumption.authorized) return { status: "blocked", reason: "approval-" + consumption.reason };

    const requestDigest = createExecutionRequestV2Digest(request);
    let lease: SnapshotExecutionLease;
    try {
      lease = await this.registry.acquire(
        request.snapshot.snapshotId,
        requestDigest,
        grantId,
        {
          workspaceIdentityDigest: request.workspace.identityDigest,
          adapterId: request.adapter.id,
          adapterVersion: request.adapter.version,
          catalogDigest: request.adapter.catalogDigest
        }
      );
    } catch {
      return { status: "blocked", reason: "snapshot-lease-unavailable" };
    }

    try {
      // Re-check integrity immediately before handing the lease to the provider.
      await lease.verify();
      const receipt = await this.provider.execute({ request, grantId, snapshot: lease });
      await lease.verify();
      validateSnapshotReceipt(receipt, request, policy, grantId, requestDigest);
      await lease.finish();
      return { status: "completed", receipt };
    } catch (error) {
      await lease.fail().catch(() => undefined);
      throw error;
    }
  }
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
