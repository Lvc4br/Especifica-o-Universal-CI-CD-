import {
  buildTrustedExecutionRequests,
  type ExecutionPolicy,
  type ExecutionReceipt,
  type TrustedExecutionRequestBuildInput,
  type TrustedExecutionRequestBuildIssue
} from "@universal-cicd/contracts";
import type { ExecutionApprovalBroker } from "./executionApproval";
import type { ExecutionCoordinator, ExecutionCoordinatorResult } from "./executionCoordinator";

export interface WorkflowExecutionInput extends Omit<TrustedExecutionRequestBuildInput, "policy"> {
  policy: ExecutionPolicy;
}

export type WorkflowExecutionResult =
  | { status: "blocked"; issues: TrustedExecutionRequestBuildIssue[] }
  | { status: "denied"; requestId: string; completedReceipts: ExecutionReceipt[] }
  | { status: "failed"; requestId: string; reason: string; completedReceipts: ExecutionReceipt[] }
  | { status: "completed"; receipts: ExecutionReceipt[] };

/**
 * Execute a validated workflow sequentially in its deterministic topological
 * order. Each step receives its own one-time approval immediately before it
 * runs. A denial or failure stops all downstream steps; prior completed work
 * is reported and is not rolled back.
 */
export class WorkflowExecutionOrchestrator {
  constructor(
    private readonly approvalBroker: ExecutionApprovalBroker,
    private readonly coordinator: ExecutionCoordinator
  ) {}

  async executeWorkflow(input: WorkflowExecutionInput): Promise<WorkflowExecutionResult> {
    const build = buildTrustedExecutionRequests(input);
    if (!build.valid) {
      return { status: "blocked", issues: build.issues };
    }
    if (build.requests.length === 0) {
      return {
        status: "blocked",
        issues: [{
          code: "EXECUTION_EMPTY_PLAN",
          path: "workflowGraph",
          message: "The validated workflow produced no executable steps."
        }]
      };
    }

    const completedReceipts: ExecutionReceipt[] = [];
    for (const request of build.requests) {
      let approval;
      try {
        approval = await this.approvalBroker.requestApproval(request, input.policy);
      } catch {
        return {
          status: "failed",
          requestId: request.requestId,
          reason: "approval-prompt-error",
          completedReceipts
        };
      }
      if (approval.status === "denied") {
        return {
          status: "denied",
          requestId: request.requestId,
          completedReceipts
        };
      }

      let execution: ExecutionCoordinatorResult;
      try {
        execution = await this.coordinator.executeApproved(
          request,
          input.policy,
          approval.grant.grantId
        );
      } catch {
        return {
          status: "failed",
          requestId: request.requestId,
          reason: "execution-provider-error",
          completedReceipts
        };
      }
      if (execution.status === "blocked") {
        return {
          status: "failed",
          requestId: request.requestId,
          reason: execution.reason,
          completedReceipts
        };
      }

      completedReceipts.push(execution.receipt);
      if (execution.receipt.outcome !== "succeeded") {
        return {
          status: "failed",
          requestId: request.requestId,
          reason: "step-" + execution.receipt.outcome,
          completedReceipts
        };
      }
    }

    return { status: "completed", receipts: completedReceipts };
  }
}
