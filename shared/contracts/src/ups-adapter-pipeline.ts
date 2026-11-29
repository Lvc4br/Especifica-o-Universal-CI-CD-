import { UPS_ADAPTER_IDS } from "./adapter-ids.generated";
import type { UpsAdapterId } from "./adapter-ids.generated";

export type { UpsAdapterId } from "./adapter-ids.generated";

export interface UpsAdapterPipelineStep {
  id: string;
  name: string;
  adapter: UpsAdapterId;
  enabled?: boolean;
  dependsOn?: string[];
  workingDirectory?: string;
  timeoutSeconds?: number;
}

export interface UpsAdapterPipeline {
  schemaVersion: "1.0";
  kind: "universal-pipeline";
  project: { name: string };
  steps: UpsAdapterPipelineStep[];
}

export interface UpsAdapterPipelineIssue {
  code: string;
  path: string;
  message: string;
}

export interface UpsAdapterPipelineValidationResult {
  valid: boolean;
  issues: UpsAdapterPipelineIssue[];
}

type UnknownRecord = Record<string, unknown>;
const adapterIds = new Set<string>(UPS_ADAPTER_IDS);

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyText(value: unknown, maxLength: number): value is string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) return false;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function onlyKeys(value: UnknownRecord, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key));
}

function validStepId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9-]{1,63}$/.test(value);
}

function validWorkingDirectory(value: unknown): value is string {
  if (!nonEmptyText(value, 1024)) return false;
  if (/^(?:[A-Za-z]:|[\\/])/.test(value)) return false;
  if (value.includes("\0")) return false;
  const segments = value.replace(/\\/g, "/").split("/");
  return segments.every(segment => segment.length > 0 && segment !== "..");
}

function addIssue(issues: UpsAdapterPipelineIssue[], code: string, path: string, message: string): void {
  issues.push({ code, path, message });
}

/** Validates UPS Adapter Pipeline 1.0; this is not the Workflow Graph format. */
export function validateUpsAdapterPipeline(value: unknown): UpsAdapterPipelineValidationResult {
  const issues: UpsAdapterPipelineIssue[] = [];
  if (!isRecord(value)) {
    addIssue(issues, "UPS_ADAPTER_ROOT", "$", "UPS Adapter Pipeline root must be an object.");
    return { valid: false, issues };
  }

  if (!onlyKeys(value, ["schemaVersion", "kind", "project", "steps"])) {
    addIssue(issues, "UPS_ADAPTER_UNKNOWN_FIELD", "$", "Unknown root property.");
  }
  if (value.schemaVersion !== "1.0") addIssue(issues, "UPS_ADAPTER_VERSION", "schemaVersion", 'Expected schemaVersion "1.0".');
  if (value.kind !== "universal-pipeline") addIssue(issues, "UPS_ADAPTER_KIND", "kind", 'Expected kind "universal-pipeline".');

  if (!isRecord(value.project)) {
    addIssue(issues, "UPS_ADAPTER_PROJECT", "project", "Project must be an object.");
  } else {
    if (!onlyKeys(value.project, ["name"])) addIssue(issues, "UPS_ADAPTER_UNKNOWN_FIELD", "project", "Unknown project property.");
    if (!nonEmptyText(value.project.name, 120)) addIssue(issues, "UPS_ADAPTER_PROJECT_NAME", "project.name", "Project name must be bounded non-empty text.");
  }

  if (!Array.isArray(value.steps) || value.steps.length < 1 || value.steps.length > 500) {
    addIssue(issues, "UPS_ADAPTER_STEP_COUNT", "steps", "Steps must contain between 1 and 500 entries.");
    return { valid: false, issues };
  }

  const ids = new Set<string>();
  const normalizedSteps: Array<{ id: string; enabled: boolean; dependsOn: string[] }> = [];
  value.steps.forEach((step, index) => {
    const path = "steps[" + index + "]";
    if (!isRecord(step)) {
      addIssue(issues, "UPS_ADAPTER_STEP", path, "Each step must be an object.");
      return;
    }
    if (!onlyKeys(step, ["id", "name", "adapter", "enabled", "dependsOn", "workingDirectory", "timeoutSeconds"])) {
      addIssue(issues, "UPS_ADAPTER_UNKNOWN_FIELD", path, "Unknown step property.");
    }
    if (!validStepId(step.id)) {
      addIssue(issues, "UPS_ADAPTER_STEP_ID", path + ".id", "Step ID does not match the required identifier pattern.");
    } else if (ids.has(step.id.toLowerCase())) {
      addIssue(issues, "UPS_ADAPTER_DUPLICATE_STEP", path + ".id", "Step IDs must be unique, ignoring case.");
    } else {
      ids.add(step.id.toLowerCase());
    }
    if (!nonEmptyText(step.name, 120)) addIssue(issues, "UPS_ADAPTER_STEP_NAME", path + ".name", "Step name must be bounded non-empty text.");
    if (typeof step.adapter !== "string" || !adapterIds.has(step.adapter)) {
      addIssue(issues, "UPS_ADAPTER_UNKNOWN_ADAPTER", path + ".adapter", "Adapter ID is not present in the versioned catalog.");
    }
    if (step.enabled !== undefined && typeof step.enabled !== "boolean") {
      addIssue(issues, "UPS_ADAPTER_ENABLED", path + ".enabled", "enabled must be a boolean.");
    }
    let dependsOn: string[] = [];
    if (step.dependsOn !== undefined) {
      if (!Array.isArray(step.dependsOn) || step.dependsOn.length > 500 || !step.dependsOn.every(validStepId)) {
        addIssue(issues, "UPS_ADAPTER_DEPENDENCIES", path + ".dependsOn", "dependsOn must be a bounded array of valid step IDs.");
      } else {
        dependsOn = step.dependsOn;
        const unique = new Set(dependsOn.map(item => item.toLowerCase()));
        if (unique.size !== dependsOn.length) addIssue(issues, "UPS_ADAPTER_DUPLICATE_DEPENDENCY", path + ".dependsOn", "Duplicate dependencies are not allowed.");
      }
    }
    if (step.workingDirectory !== undefined && !validWorkingDirectory(step.workingDirectory)) {
      addIssue(issues, "UPS_ADAPTER_WORKING_DIRECTORY", path + ".workingDirectory", "Working directory must be relative and cannot traverse outside the project.");
    }
    if (step.timeoutSeconds !== undefined && (!Number.isInteger(step.timeoutSeconds) || Number(step.timeoutSeconds) < 1 || Number(step.timeoutSeconds) > 3600)) {
      addIssue(issues, "UPS_ADAPTER_TIMEOUT", path + ".timeoutSeconds", "timeoutSeconds must be an integer between 1 and 3600.");
    }
    if (validStepId(step.id)) normalizedSteps.push({ id: step.id, enabled: step.enabled !== false, dependsOn });
  });

  const byId = new Map(normalizedSteps.map(step => [step.id.toLowerCase(), step]));
  for (const step of normalizedSteps) {
    for (const dependency of step.dependsOn) {
      const target = byId.get(dependency.toLowerCase());
      if (!target) addIssue(issues, "UPS_ADAPTER_MISSING_DEPENDENCY", "steps." + step.id + ".dependsOn", "Dependency does not exist: " + dependency);
      else if (step.enabled && !target.enabled) addIssue(issues, "UPS_ADAPTER_DISABLED_DEPENDENCY", "steps." + step.id + ".dependsOn", "Enabled steps cannot depend on disabled steps.");
    }
  }

  const visited = new Set<string>();
  const visiting = new Set<string>();
  const visit = (id: string): void => {
    const key = id.toLowerCase();
    if (visiting.has(key)) {
      addIssue(issues, "UPS_ADAPTER_CYCLE", "steps", "Dependency cycle detected involving " + id + ".");
      return;
    }
    if (visited.has(key)) return;
    visiting.add(key);
    const current = byId.get(key);
    for (const dependency of current?.dependsOn ?? []) {
      if (byId.has(dependency.toLowerCase())) visit(dependency);
    }
    visiting.delete(key);
    visited.add(key);
  };
  for (const step of normalizedSteps) visit(step.id);

  return { valid: issues.length === 0, issues };
}
