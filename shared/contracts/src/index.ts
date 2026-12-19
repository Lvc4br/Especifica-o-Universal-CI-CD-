/** Stable, transport-neutral contracts shared by the editor and GitHub integrations. */

export type PipelineStageState =
  | "queued"
  | "running"
  | "passed"
  | "failed"
  | "warning"
  | "skipped"
  | "blocked"
  | "not_implemented";

export interface PipelineStageResult {
  id: string;
  name: string;
  state: PipelineStageState;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
  exitCode?: number;
  summary?: string;
}

export interface PipelineRunSummary {
  schemaVersion: "1.0";
  runId: string;
  projectPath: string;
  status: PipelineStageState;
  startedAt: string;
  completedAt?: string;
  stages: PipelineStageResult[];
  reportPath?: string;
}

export interface IntegrationHealth {
  component: "engine" | "vscode" | "github-app";
  status: "available" | "unavailable" | "not-configured";
  version?: string;
  message?: string;
}

export { validateWorkspaceEvidence } from "./workspace-evidence";
export { validateWorkspacePlan } from "./workspace-plan";
export type {
  WorkspaceDeclaredScript,
  WorkspaceEvidenceIssue,
  WorkspaceEvidenceSnapshot,
  WorkspaceEvidenceValidationResult,
  WorkspaceTechnologyEvidence
} from "./workspace-evidence";
export type {
  WorkspacePlanCategory,
  WorkspacePlanIssue,
  WorkspacePlanSnapshot,
  WorkspacePlanStatus,
  WorkspacePlanStep,
  WorkspacePlanValidationResult
} from "./workspace-plan";

export { validateWorkflowGraph } from "./workflow-graph-validator";
export type { WorkflowGraphValidationIssue, WorkflowGraphValidationResult } from "./workflow-graph-validator";

export { generateWorkflowGraphPlan } from "./workflow-graph-plan";
export type { WorkflowGraphPlan, WorkflowGraphPlanResult, WorkflowGraphPlannedJob, WorkflowGraphPlannedStep } from "./workflow-graph-plan";

export { resolvePlanCapabilities } from "./capability-resolution";
export type { CapabilityRunner, CapabilityResolution, CapabilityResolutionResult, JobResolution, RunnerStatus } from "./capability-resolution";

export { analyzePipelineIntelligence } from "./pipeline-intelligence";
export type { PipelineIntelligence, PipelineIntelligenceDiagnostic, PipelineIntelligenceResult } from "./pipeline-intelligence";

export { evaluatePipelinePolicy } from "./policy-engine";
export type { PipelinePolicyRule, PipelinePolicySet, PolicyAssessment, PolicyEvaluationResult, PolicyEffect, PolicyFinding } from "./policy-engine";

export { convertUpsToWorkflowGraph, convertWorkflowGraphToUps } from "./pipeline-format-converter";
export type {
  AdapterCatalogDocument,
  AdapterCatalogEntry,
  AdapterCatalogVariant,
  PipelineConversionIssue,
  PipelineConversionResult
} from "./pipeline-format-converter";

export {
  validateExecutionRequest,
  validateExecutionPolicy,
  validateApprovalGrant,
  validateExecutionReceipt,
  validateExecutionRequestV2,
  validateApprovalGrantV2
} from "./execution-authorization";
export type {
  ExecutionAction,
  ExecutionRequest,
  ExecutionPolicy,
  ApprovalGrant,
  ExecutionReceipt,
  ExecutionRequestV2,
  ExecutionSnapshotReferenceV1,
  ApprovalGrantV2,
  ExecutionAuthorizationIssue,
  ExecutionAuthorizationValidationResult
} from "./execution-authorization";

export { buildTrustedExecutionRequests } from "./trusted-execution-request-builder";
export type { TrustedExecutionRequestBuildInput, TrustedExecutionRequestBuildIssue, TrustedExecutionRequestBuildResult } from "./trusted-execution-request-builder";

export { validateAdapterInputDeclaration } from "./adapter-input-contract";
export type { AdapterInputDeclaration, AdapterInputContractIssue, AdapterInputContractValidationResult } from "./adapter-input-contract";

export { isValidQualityDateTime, validateQualityDiagnostic } from "./quality-diagnostic";
export type { QualityCapability, QualityDiagnostic, QualityDiagnosticValidationResult, QualitySeverity } from "./quality-diagnostic";
export { evaluateQualityGate } from "./quality-gate";
export type { QualityGatePolicy, QualityGateResult } from "./quality-gate";
