import type { ExecutionPolicy, ExecutionReceipt } from "@universal-cicd/contracts";
import { HostApprovalGrantStore } from "./executionAuthorization.js";
import {
  createHostApprovalService,
  type ApprovalChoice,
  type ApprovalDecision,
  type ApprovalPreview,
  type HostContext,
  type HostConstructedCandidate
} from "./hostApprovalService.js";
import {
  buildTrustedExecutionRequest,
  type TrustedExecutionAdapter,
  type TrustedWorkflowStep
} from "./trustedExecutionRequestBuilder.js";
import { TrustedProcessRunner } from "./trustedProcessRunner.js";

export interface HostExecutionCoordinatorInput {
  graph: unknown;
  jobId: string;
  stepId: string;
  canonicalWorkspaceUri: string;
  workspaceRoot: string;
  workspaceIdentityDigest: string;
  now?: () => Date;
}
export interface HostExecutionCoordinatorDependencies {
  grantStore?: HostApprovalGrantStore;
  runner: TrustedProcessRunner;
  getPolicy(): ExecutionPolicy;
  getCurrentContext(): HostContext | undefined;
  resolveAdapter(step: Readonly<TrustedWorkflowStep>, workspaceRoot: string): Promise<TrustedExecutionAdapter | undefined> | TrustedExecutionAdapter | undefined;
  showModal(preview: ApprovalPreview): Promise<ApprovalChoice>;
}
export type HostExecutionCoordinatorResult =
  | ApprovalDecision
  | { status: "completed"; receipt: ExecutionReceipt };

/**
 * Host-only composition of trusted request building, explicit approval and the
 * local process runner. The grant ID never leaves the grant store; the runner
 * consumes the one-use capability by matching the immutable request digest.
 */
export function createHostExecutionCoordinator(
  dependencies: HostExecutionCoordinatorDependencies
): {
  execute(input: HostExecutionCoordinatorInput): Promise<HostExecutionCoordinatorResult>;
  revokePending(): void;
} {
  const grantStore = dependencies.grantStore ?? new HostApprovalGrantStore();
  const approval = createHostApprovalService({
    grantStore,
    getPolicy: dependencies.getPolicy,
    getCurrentContext: dependencies.getCurrentContext,
    showModal: dependencies.showModal
  });

  return {
    async execute(input): Promise<HostExecutionCoordinatorResult> {
      try {
        const policy = dependencies.getPolicy();
        const built = await buildTrustedExecutionRequest({
          ...input,
          policy,
          policyRevision: policy.revision,
          resolveAdapter: dependencies.resolveAdapter
        });
        const candidate: HostConstructedCandidate = {
          request: built.request,
          adapterDisplayName: built.approval.adapterDisplayName,
          effectsKnown: built.approval.effectsKnown,
          knownSideEffects: built.approval.knownSideEffects,
          mayRunProjectCode: built.approval.mayRunProjectCode
        };
        const decision = await approval.requestApproval(candidate);
        if (decision.status !== "approved") return decision;

        try {
          const receipt = await dependencies.runner.run({
            request: built.request,
            policy: dependencies.getPolicy()
          });
          return { status: "completed", receipt };
        } catch {
          // A stale policy or failed preflight must never leave a reusable grant.
          grantStore.revokeForRequest(built.request);
          return { status: "blocked" };
        }
      } catch {
        return { status: "blocked" };
      }
    },
    revokePending(): void {
      approval.revokePending();
    }
  };
}
