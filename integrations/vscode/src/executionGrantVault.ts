import type {
  ApprovalGrant,
  ExecutionAuthorizationContext,
  ExecutionPolicy,
  ExecutionRequest
} from "@universal-cicd/contracts";
import { InMemoryApprovalGrantVault } from "./executionApproval";

const vault = new InMemoryApprovalGrantVault();

/** Store a grant issued by the trusted VS Code approval flow. */
export function storeLocalExecutionGrant(grant: ApprovalGrant): void {
  vault.store(grant);
}

/**
 * Consume and revalidate a grant against the current request, policy, source,
 * catalog and workspace state. Failed attempts also consume the grant.
 */
export function consumeLocalExecutionGrant(
  grantId: string,
  request: ExecutionRequest,
  policy: ExecutionPolicy,
  current: Omit<ExecutionAuthorizationContext, "requestDigest">
): ApprovalGrant | undefined {
  return vault.consume(grantId, request, policy, current);
}

/** Clear all process-local approvals during extension shutdown. */
export function clearLocalExecutionGrants(): void {
  vault.clear();
}

export function getLocalExecutionGrantCount(): number {
  return vault.size;
}
