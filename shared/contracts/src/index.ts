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

export { validateUpsPipeline } from "./ups-validator";
export type { UpsValidationIssue, UpsValidationResult } from "./ups-validator";

export { generateUpsExecutionPlan } from "./ups-execution-plan";
export type { UpsExecutionPlan, UpsPlanResult, UpsPlannedJob, UpsPlannedStep } from "./ups-execution-plan";

export { resolvePlanCapabilities } from "./capability-resolution";
export type { CapabilityRunner, CapabilityResolution, CapabilityResolutionResult, JobResolution, RunnerStatus } from "./capability-resolution";

export { analyzePipelineIntelligence } from "./pipeline-intelligence";
export type { PipelineIntelligence, PipelineIntelligenceDiagnostic, PipelineIntelligenceResult } from "./pipeline-intelligence";

export { evaluatePipelinePolicy } from "./policy-engine";
export type { PipelinePolicyRule, PipelinePolicySet, PolicyAssessment, PolicyEvaluationResult, PolicyEffect, PolicyFinding } from "./policy-engine";
