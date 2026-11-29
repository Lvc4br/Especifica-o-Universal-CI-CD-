export type WorkspacePlanCategory = "quality" | "build" | "security" | "ci";
export type WorkspacePlanStatus = "review-required" | "blocked" | "informational";

export interface WorkspacePlanStep {
  id: string;
  title: string;
  category: WorkspacePlanCategory;
  status: WorkspacePlanStatus;
  rationale: string;
  evidence: string[];
  requiredTools: string[];
  executionEnabled: false;
  approvalRequired: true;
}

/**
 * Review-only plan derived from local workspace evidence.
 * It is not an executable pipeline and never grants execution permission.
 */
export interface WorkspacePlanSnapshot {
  schemaVersion: 1;
  generatedBy: "universal-cicd-native-planner";
  mode: "declarative-only";
  technologyCount: number;
  existingCi: string[];
  steps: WorkspacePlanStep[];
  warnings: string[];
}

export interface WorkspacePlanIssue {
  code: string;
  path: string;
  message: string;
}

export interface WorkspacePlanValidationResult {
  valid: boolean;
  issues: WorkspacePlanIssue[];
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, max: number): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) return false;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function onlyKeys(value: UnknownRecord, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key));
}

function issue(issues: WorkspacePlanIssue[], code: string, path: string, message: string): void {
  issues.push({ code, path, message });
}

/** Runtime validation for plans loaded from storage or exchanged between providers. */
export function validateWorkspacePlan(value: unknown): WorkspacePlanValidationResult {
  const issues: WorkspacePlanIssue[] = [];
  if (!isRecord(value)) {
    issue(issues, "WORKSPACE_PLAN_ROOT", "$", "Workspace plan must be an object.");
    return { valid: false, issues };
  }

  if (!onlyKeys(value, ["schemaVersion", "generatedBy", "mode", "technologyCount", "existingCi", "steps", "warnings"])) {
    issue(issues, "WORKSPACE_PLAN_UNKNOWN_FIELD", "$", "Unknown workspace plan field.");
  }
  if (value.schemaVersion !== 1) issue(issues, "WORKSPACE_PLAN_VERSION", "schemaVersion", "Expected workspace plan schema version 1.");
  if (value.generatedBy !== "universal-cicd-native-planner") issue(issues, "WORKSPACE_PLAN_GENERATOR", "generatedBy", "Unknown plan generator.");
  if (value.mode !== "declarative-only") issue(issues, "WORKSPACE_PLAN_MODE", "mode", "Workspace plan must remain declarative-only.");
  if (!Number.isInteger(value.technologyCount) || Number(value.technologyCount) < 0 || Number(value.technologyCount) > 100) {
    issue(issues, "WORKSPACE_PLAN_TECHNOLOGY_COUNT", "technologyCount", "Technology count must be an integer between 0 and 100.");
  }
  if (!Array.isArray(value.existingCi) || value.existingCi.length > 50 || !value.existingCi.every(item => boundedText(item, 100))) {
    issue(issues, "WORKSPACE_PLAN_CI", "existingCi", "Existing CI providers must be an array of at most 50 bounded strings.");
  }
  if (!Array.isArray(value.steps) || value.steps.length > 500) {
    issue(issues, "WORKSPACE_PLAN_STEPS", "steps", "Plan steps must be an array with at most 500 entries.");
  } else {
    const ids = new Set<string>();
    value.steps.forEach((step, index) => {
      const path = "steps[" + index + "]";
      if (!isRecord(step)) {
        issue(issues, "WORKSPACE_PLAN_STEP", path, "Plan step must be an object.");
        return;
      }
      if (!onlyKeys(step, ["id", "title", "category", "status", "rationale", "evidence", "requiredTools", "executionEnabled", "approvalRequired"])) {
        issue(issues, "WORKSPACE_PLAN_UNKNOWN_FIELD", path, "Unknown plan step field.");
      }
      if (!boundedText(step.id, 100) || !/^[a-z][a-z0-9-]*$/.test(String(step.id))) {
        issue(issues, "WORKSPACE_PLAN_STEP_ID", path + ".id", "Step ID must be a lowercase identifier.");
      } else if (ids.has(step.id)) {
        issue(issues, "WORKSPACE_PLAN_DUPLICATE_STEP", path + ".id", "Step IDs must be unique.");
      } else {
        ids.add(step.id);
      }
      if (!boundedText(step.title, 200)) issue(issues, "WORKSPACE_PLAN_TITLE", path + ".title", "Step title must be a bounded string.");
      if (!["quality", "build", "security", "ci"].includes(String(step.category))) issue(issues, "WORKSPACE_PLAN_CATEGORY", path + ".category", "Unknown plan category.");
      if (!["review-required", "blocked", "informational"].includes(String(step.status))) issue(issues, "WORKSPACE_PLAN_STATUS", path + ".status", "Unknown plan status.");
      if (!boundedText(step.rationale, 1000)) issue(issues, "WORKSPACE_PLAN_RATIONALE", path + ".rationale", "Step rationale must be a bounded string.");
      if (!Array.isArray(step.evidence) || step.evidence.length > 100 || !step.evidence.every(item => boundedText(item, 1024))) {
        issue(issues, "WORKSPACE_PLAN_EVIDENCE", path + ".evidence", "Step evidence must contain at most 100 bounded strings.");
      }
      if (!Array.isArray(step.requiredTools) || step.requiredTools.length > 50 || !step.requiredTools.every(item => boundedText(item, 120))) {
        issue(issues, "WORKSPACE_PLAN_TOOLS", path + ".requiredTools", "Required tools must contain at most 50 bounded strings.");
      }
      if (step.executionEnabled !== false) issue(issues, "WORKSPACE_PLAN_EXECUTION", path + ".executionEnabled", "Native plan steps cannot enable execution.");
      if (step.approvalRequired !== true) issue(issues, "WORKSPACE_PLAN_APPROVAL", path + ".approvalRequired", "Every native plan step must require review/approval.");
    });
  }
  if (!Array.isArray(value.warnings) || value.warnings.length > 100 || !value.warnings.every(item => boundedText(item, 500))) {
    issue(issues, "WORKSPACE_PLAN_WARNINGS", "warnings", "Warnings must contain at most 100 bounded strings.");
  }
  return { valid: issues.length === 0, issues };
}
