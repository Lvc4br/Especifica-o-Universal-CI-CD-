import {
  validateExecutionPolicy,
  validateExecutionReceipt,
  validateExecutionRequest,
  type ExecutionPolicy,
  type ExecutionReceipt,
  type ExecutionRequest
} from "@universal-cicd/contracts";
import {
  digestExecutionRequest,
  type ExecutionApprovalBroker
} from "./executionApproval";

export interface IsolatedExecutionProviderCapabilities {
  isolation: "ephemeral";
  workspaceAccess: "read-only" | "copy-on-write";
  networkAccess: "disabled";
  secretAccess: "disabled" | "workspace-files-readable";
  hostFilesystemAccess: "disabled";
  timeoutEnforced: true;
  outputCapsEnforced: true;
  cleanupGuaranteed: true;
  maxProcesses: number;
}

export interface IsolatedExecutionProvider {
  capabilities: IsolatedExecutionProviderCapabilities;
  execute(input: {
    request: ExecutionRequest;
    grantId: string;
  }): Promise<ExecutionReceipt>;
}

export type ExecutionCoordinatorResult =
  | { status: "completed"; receipt: ExecutionReceipt }
  | { status: "blocked"; reason: string };

/**
 * Host-side gate between one-time approval and an isolated execution provider.
 * It never spawns a process itself. A provider must be separately implemented,
 * reviewed and attested by the deployment host before it can be injected.
 */
export class ExecutionCoordinator {
  private readonly capabilities: IsolatedExecutionProviderCapabilities;

  constructor(
    private readonly approvalBroker: ExecutionApprovalBroker,
    private readonly provider: IsolatedExecutionProvider
  ) {
    if (!provider || typeof provider.execute !== "function" ||
        !provider.capabilities || typeof provider.capabilities !== "object") {
      throw new TypeError("An isolated execution provider is required");
    }
    this.capabilities = Object.freeze({ ...provider.capabilities });
  }

  async executeApproved(
    request: ExecutionRequest,
    policy: ExecutionPolicy,
    grantId: string
  ): Promise<ExecutionCoordinatorResult> {
    const requestValidation = validateExecutionRequest(request);
    const policyValidation = validateExecutionPolicy(policy);
    if (!requestValidation.valid || !policyValidation.valid) {
      return { status: "blocked", reason: "invalid-request-or-policy" };
    }
    if (request.policyRevision !== policy.revision ||
        !policy.allowedAdapterIds.includes(request.adapter.id) ||
        request.action.some(action => !policy.allowedActions.includes(action))) {
      return { status: "blocked", reason: "policy-denied" };
    }

    const capabilityIssue = validateProviderCapabilities(
      this.capabilities,
      request.limits.maxProcesses
    );
    if (capabilityIssue) return { status: "blocked", reason: capabilityIssue };

    const grant = this.approvalBroker.consumeGrant(grantId, request, policy);
    if (!grant.authorized) {
      return { status: "blocked", reason: "approval-" + grant.reason };
    }

    // Errors intentionally propagate. The single-use grant remains consumed.
    const receipt = await this.provider.execute({ request, grantId });
    validateReceiptBinding(receipt, request, policy, grantId);
    return { status: "completed", receipt };
  }
}

function validateProviderCapabilities(
  capabilities: IsolatedExecutionProviderCapabilities,
  requestedProcesses: number
): string | undefined {
  if (!capabilities || capabilities.isolation !== "ephemeral") return "provider-not-ephemeral";
  if (capabilities.workspaceAccess !== "read-only" && capabilities.workspaceAccess !== "copy-on-write") return "provider-workspace-isolation-required";
  if (capabilities.networkAccess !== "disabled") return "provider-network-must-be-disabled";
  if (capabilities.secretAccess !== "disabled") return "provider-workspace-files-may-expose-secrets";
  if (capabilities.hostFilesystemAccess !== "disabled") return "provider-host-filesystem-must-be-disabled";
  if (capabilities.timeoutEnforced !== true) return "provider-timeout-enforcement-required";
  if (capabilities.outputCapsEnforced !== true) return "provider-output-caps-required";
  if (capabilities.cleanupGuaranteed !== true) return "provider-cleanup-required";
  if (!Number.isSafeInteger(capabilities.maxProcesses) ||
      capabilities.maxProcesses < requestedProcesses) return "provider-process-limit-insufficient";
  return undefined;
}

function validateReceiptBinding(
  receipt: ExecutionReceipt,
  request: ExecutionRequest,
  policy: ExecutionPolicy,
  grantId: string
): void {
  const validation = validateExecutionReceipt(receipt);
  if (!validation.valid) {
    throw new TypeError("Execution provider returned an invalid receipt: " +
      validation.issues.map(issue => issue.code).join(", "));
  }

  const requestDigest = digestExecutionRequest(request);
  if (receipt.requestDigest !== requestDigest ||
      receipt.workspaceIdentityDigest !== request.workspace.identityDigest ||
      receipt.adapterId !== request.adapter.id ||
      receipt.adapterVersion !== request.adapter.version ||
      receipt.policyRevision !== policy.revision ||
      receipt.grantId !== grantId) {
    throw new Error("Execution receipt does not match the approved request");
  }

  const startedAt = Date.parse(receipt.startedAt);
  const completedAt = Date.parse(receipt.completedAt);
  const requestedAt = Date.parse(request.createdAt);
  if (startedAt < requestedAt ||
      completedAt - startedAt > request.limits.timeoutMs) {
    throw new Error("Execution provider violated request timing limits");
  }
  if (receipt.stdout.bytes > request.limits.maxStdoutBytes ||
      receipt.stderr.bytes > request.limits.maxStderrBytes) {
    throw new Error("Execution provider exceeded output byte limits");
  }
  if (receipt.outcome === "succeeded" && receipt.exitCode !== 0) {
    throw new Error("Successful execution receipt must have exit code zero");
  }
}
