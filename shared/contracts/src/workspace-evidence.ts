export interface WorkspaceTechnologyEvidence {
  id: string;
  label: string;
  evidence: string[];
  confidence: "high" | "medium" | "low";
  capabilities: {
    inspect: boolean;
    plan: boolean;
    execute: false;
  };
  notes: string[];
}

export interface WorkspaceDeclaredScript {
  name: string;
  command: string;
}

/**
 * Versioned, local-only snapshot of facts observed during workspace discovery.
 * It is evidence for planning, not proof that a toolchain or adapter can execute.
 */
export interface WorkspaceEvidenceSnapshot {
  schemaVersion: "1";
  generatedBy: "universal-cicd-workspace-analysis";
  mode: "read-only";
  technologies: WorkspaceTechnologyEvidence[];
  ciSystems: string[];
  packageManager?: string;
  scripts: WorkspaceDeclaredScript[];
  filesInspected: number;
  warnings: string[];
}

export interface WorkspaceEvidenceIssue {
  code: string;
  path: string;
  message: string;
}

export interface WorkspaceEvidenceValidationResult {
  valid: boolean;
  issues: WorkspaceEvidenceIssue[];
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isBoundedString(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length > 0 &&
    value.length <= maxLength && !/[\u0000-\u001f\u007f]/.test(value);
}

function hasOnlyKeys(value: UnknownRecord, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}

function isSafeRelativeEvidencePath(value: unknown): value is string {
  if (!isBoundedString(value, 1024)) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value) || value.includes("\\")) return false;
  const segments = value.split("/");
  return segments.every(segment => segment.length > 0 && segment !== "." && segment !== "..");
}

function issue(issues: WorkspaceEvidenceIssue[], code: string, path: string, message: string): void {
  issues.push({ code, path, message });
}

/** Validate untrusted serialized workspace evidence without executing or reading files. */
export function validateWorkspaceEvidence(value: unknown): WorkspaceEvidenceValidationResult {
  const issues: WorkspaceEvidenceIssue[] = [];
  if (!isRecord(value)) {
    issue(issues, "WORKSPACE_EVIDENCE_ROOT", "$", "Workspace evidence must be an object.");
    return { valid: false, issues };
  }

  const allowedRoot = ["schemaVersion", "generatedBy", "mode", "technologies", "ciSystems", "packageManager", "scripts", "filesInspected", "warnings"];
  if (!hasOnlyKeys(value, allowedRoot)) issue(issues, "WORKSPACE_EVIDENCE_UNKNOWN_FIELD", "$", "Unknown workspace evidence field.");
  if (value.schemaVersion !== "1") issue(issues, "WORKSPACE_EVIDENCE_VERSION", "schemaVersion", 'Expected schema version "1".');
  if (value.generatedBy !== "universal-cicd-workspace-analysis") issue(issues, "WORKSPACE_EVIDENCE_GENERATOR", "generatedBy", "Unknown evidence generator.");
  if (value.mode !== "read-only") issue(issues, "WORKSPACE_EVIDENCE_MODE", "mode", "Workspace evidence must be read-only.");

  if (!Array.isArray(value.technologies) || value.technologies.length > 100) {
    issue(issues, "WORKSPACE_EVIDENCE_TECHNOLOGIES", "technologies", "Technologies must be an array with at most 100 entries.");
  } else {
    const ids = new Set<string>();
    value.technologies.forEach((item, index) => {
      const path = "technologies[" + index + "]";
      if (!isRecord(item)) {
        issue(issues, "WORKSPACE_EVIDENCE_TECHNOLOGY", path, "Technology evidence must be an object.");
        return;
      }
      if (!hasOnlyKeys(item, ["id", "label", "evidence", "confidence", "capabilities", "notes"])) {
        issue(issues, "WORKSPACE_EVIDENCE_UNKNOWN_FIELD", path, "Unknown technology evidence field.");
      }
      if (!isBoundedString(item.id, 80) || !/^[a-z][a-z0-9-]*$/.test(String(item.id))) {
        issue(issues, "WORKSPACE_EVIDENCE_TECHNOLOGY_ID", path + ".id", "Technology ID must be a lowercase identifier.");
      } else if (ids.has(item.id)) {
        issue(issues, "WORKSPACE_EVIDENCE_DUPLICATE_TECHNOLOGY", path + ".id", "Technology IDs must be unique.");
      } else {
        ids.add(item.id);
      }
      if (!isBoundedString(item.label, 160)) issue(issues, "WORKSPACE_EVIDENCE_LABEL", path + ".label", "Technology label must be a bounded non-empty string.");
      if (!["high", "medium", "low"].includes(String(item.confidence))) issue(issues, "WORKSPACE_EVIDENCE_CONFIDENCE", path + ".confidence", "Confidence must be high, medium or low.");
      if (!Array.isArray(item.evidence) || item.evidence.length > 100 || !item.evidence.every(isSafeRelativeEvidencePath)) {
        issue(issues, "WORKSPACE_EVIDENCE_PATHS", path + ".evidence", "Evidence must contain at most 100 safe workspace-relative paths.");
      }
      if (!isRecord(item.capabilities) || !hasOnlyKeys(item.capabilities, ["inspect", "plan", "execute"]) ||
          typeof item.capabilities.inspect !== "boolean" || typeof item.capabilities.plan !== "boolean" ||
          item.capabilities.execute !== false) {
        issue(issues, "WORKSPACE_EVIDENCE_CAPABILITIES", path + ".capabilities", "Capabilities must be boolean inspect/plan values and execute=false.");
      }
      if (!Array.isArray(item.notes) || item.notes.length > 30 || !item.notes.every(note => isBoundedString(note, 500))) {
        issue(issues, "WORKSPACE_EVIDENCE_NOTES", path + ".notes", "Notes must contain at most 30 bounded strings.");
      }
    });
  }

  if (!Array.isArray(value.ciSystems) || value.ciSystems.length > 50 ||
      !value.ciSystems.every(item => isBoundedString(item, 100))) {
    issue(issues, "WORKSPACE_EVIDENCE_CI", "ciSystems", "CI systems must be an array of at most 50 bounded strings.");
  }
  if (value.packageManager !== undefined && !isBoundedString(value.packageManager, 100)) {
    issue(issues, "WORKSPACE_EVIDENCE_PACKAGE_MANAGER", "packageManager", "Package manager must be a bounded string.");
  }
  if (!Array.isArray(value.scripts) || value.scripts.length > 30) {
    issue(issues, "WORKSPACE_EVIDENCE_SCRIPTS", "scripts", "Declared scripts must be an array with at most 30 entries.");
  } else {
    value.scripts.forEach((script, index) => {
      const path = "scripts[" + index + "]";
      const commandIsBounded = isRecord(script) && typeof script.command === "string" &&
        script.command.length <= 180 && !script.command.split("").some(character => {
          const code = character.charCodeAt(0);
          return code < 32 || code === 127;
        });
      if (!isRecord(script) || !hasOnlyKeys(script, ["name", "command"]) ||
          !isBoundedString(script.name, 80) || !commandIsBounded) {
        issue(issues, "WORKSPACE_EVIDENCE_SCRIPT", path, "Each declared script requires a bounded name and command.");
      }
    });
  }
  if (!Number.isInteger(value.filesInspected) || Number(value.filesInspected) < 0 || Number(value.filesInspected) > 10000) {
    issue(issues, "WORKSPACE_EVIDENCE_FILE_COUNT", "filesInspected", "filesInspected must be an integer between 0 and 10000.");
  }
  if (!Array.isArray(value.warnings) || value.warnings.length > 100 ||
      !value.warnings.every(warning => isBoundedString(warning, 500))) {
    issue(issues, "WORKSPACE_EVIDENCE_WARNINGS", "warnings", "Warnings must be an array of at most 100 bounded strings.");
  }

  return { valid: issues.length === 0, issues };
}
