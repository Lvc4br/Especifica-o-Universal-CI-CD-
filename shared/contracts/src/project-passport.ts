import type { WorkspaceEvidenceSnapshot } from "./workspace-evidence";
import { validateWorkspaceEvidence } from "./workspace-evidence";
import type { WorkspacePlanSnapshot } from "./workspace-plan";
import { validateWorkspacePlan } from "./workspace-plan";

export interface ProjectPassportTechnology {
  id: string;
  label: string;
  confidence: "high" | "medium" | "low";
  evidence: string[];
}

export interface ProjectPassportEvent {
  id: string;
  type: "analysis-refreshed";
  at: string;
  summary: string;
}

/**
 * Local-only, privacy-minimized record of a project's technical evolution.
 * It stores evidence paths and script names, never source contents or script commands.
 */
export interface ProjectPassportSnapshot {
  schemaVersion: "1";
  passportId: string;
  workspaceFingerprint: string;
  projectName: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
  technologies: ProjectPassportTechnology[];
  ciSystems: string[];
  packageManager?: string;
  scriptNames: string[];
  currentPlan?: WorkspacePlanSnapshot;
  events: ProjectPassportEvent[];
}

export interface ProjectPassportIssue {
  code: string;
  path: string;
  message: string;
}

export interface ProjectPassportValidationResult {
  valid: boolean;
  issues: ProjectPassportIssue[];
}

export interface CreateProjectPassportInput {
  projectName: string;
  workspaceFingerprint: string;
  evidence: WorkspaceEvidenceSnapshot;
  plan: WorkspacePlanSnapshot;
  previous?: ProjectPassportSnapshot;
  now: string;
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, maxLength: number): value is string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maxLength) return false;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function onlyKeys(value: UnknownRecord, keys: readonly string[]): boolean {
  return Object.keys(value).every(key => keys.includes(key));
}

function safeRelativePath(value: unknown): value is string {
  if (!boundedText(value, 1024)) return false;
  if (value.startsWith("/") || /^[A-Za-z]:/.test(value) || value.includes("\\")) return false;
  return value.split("/").every(segment => segment.length > 0 && segment !== "." && segment !== "..");
}

function issue(issues: ProjectPassportIssue[], code: string, path: string, message: string): void {
  issues.push({ code, path, message });
}

export function validateProjectPassport(value: unknown): ProjectPassportValidationResult {
  const issues: ProjectPassportIssue[] = [];
  if (!isRecord(value)) {
    issue(issues, "PROJECT_PASSPORT_ROOT", "$", "Project Passport must be an object.");
    return { valid: false, issues };
  }

  const allowed = ["schemaVersion", "passportId", "workspaceFingerprint", "projectName", "createdAt", "updatedAt", "revision", "technologies", "ciSystems", "packageManager", "scriptNames", "currentPlan", "events"];
  if (!onlyKeys(value, allowed)) issue(issues, "PROJECT_PASSPORT_UNKNOWN_FIELD", "$", "Unknown Project Passport field.");
  if (value.schemaVersion !== "1") issue(issues, "PROJECT_PASSPORT_VERSION", "schemaVersion", 'Expected schema version "1".');
  if (typeof value.workspaceFingerprint !== "string" || !/^[a-f0-9]{64}$/.test(value.workspaceFingerprint)) {
    issue(issues, "PROJECT_PASSPORT_FINGERPRINT", "workspaceFingerprint", "Workspace fingerprint must be a SHA-256 hex digest.");
  }
  if (typeof value.passportId !== "string" || value.passportId !== "sha256:" + String(value.workspaceFingerprint)) {
    issue(issues, "PROJECT_PASSPORT_ID", "passportId", "Passport ID must be derived from the workspace fingerprint.");
  }
  if (!boundedText(value.projectName, 160)) issue(issues, "PROJECT_PASSPORT_NAME", "projectName", "Project name must be a bounded non-empty string.");
  if (!isIsoTimestamp(value.createdAt)) issue(issues, "PROJECT_PASSPORT_CREATED_AT", "createdAt", "createdAt must be an ISO 8601 UTC timestamp.");
  if (!isIsoTimestamp(value.updatedAt)) issue(issues, "PROJECT_PASSPORT_UPDATED_AT", "updatedAt", "updatedAt must be an ISO 8601 UTC timestamp.");
  if (isIsoTimestamp(value.createdAt) && isIsoTimestamp(value.updatedAt) && Date.parse(value.updatedAt) < Date.parse(value.createdAt)) {
    issue(issues, "PROJECT_PASSPORT_TIME_ORDER", "updatedAt", "updatedAt cannot be earlier than createdAt.");
  }
  if (!Number.isInteger(value.revision) || Number(value.revision) < 1 || Number(value.revision) > 1_000_000) {
    issue(issues, "PROJECT_PASSPORT_REVISION", "revision", "Revision must be an integer between 1 and 1000000.");
  }

  if (!Array.isArray(value.technologies) || value.technologies.length > 100) {
    issue(issues, "PROJECT_PASSPORT_TECHNOLOGIES", "technologies", "Technologies must be an array with at most 100 entries.");
  } else {
    const ids = new Set<string>();
    value.technologies.forEach((technology, index) => {
      const path = "technologies[" + index + "]";
      if (!isRecord(technology)) {
        issue(issues, "PROJECT_PASSPORT_TECHNOLOGY", path, "Technology must be an object.");
        return;
      }
      if (!onlyKeys(technology, ["id", "label", "confidence", "evidence"])) {
        issue(issues, "PROJECT_PASSPORT_UNKNOWN_FIELD", path, "Unknown technology field.");
      }
      if (!boundedText(technology.id, 80) || !/^[a-z][a-z0-9-]*$/.test(String(technology.id))) {
        issue(issues, "PROJECT_PASSPORT_TECHNOLOGY_ID", path + ".id", "Technology ID must be a lowercase identifier.");
      } else if (ids.has(technology.id)) {
        issue(issues, "PROJECT_PASSPORT_DUPLICATE_TECHNOLOGY", path + ".id", "Technology IDs must be unique.");
      } else {
        ids.add(technology.id);
      }
      if (!boundedText(technology.label, 160)) issue(issues, "PROJECT_PASSPORT_TECHNOLOGY_LABEL", path + ".label", "Technology label must be bounded text.");
      if (!["high", "medium", "low"].includes(String(technology.confidence))) issue(issues, "PROJECT_PASSPORT_CONFIDENCE", path + ".confidence", "Unknown evidence confidence.");
      if (!Array.isArray(technology.evidence) || technology.evidence.length > 100 || !technology.evidence.every(safeRelativePath)) {
        issue(issues, "PROJECT_PASSPORT_EVIDENCE", path + ".evidence", "Evidence must contain safe relative paths.");
      }
    });
  }

  if (!Array.isArray(value.ciSystems) || value.ciSystems.length > 50 || !value.ciSystems.every(item => boundedText(item, 100))) {
    issue(issues, "PROJECT_PASSPORT_CI", "ciSystems", "CI systems must contain at most 50 bounded strings.");
  }
  if (value.packageManager !== undefined && !boundedText(value.packageManager, 100)) {
    issue(issues, "PROJECT_PASSPORT_PACKAGE_MANAGER", "packageManager", "Package manager must be bounded text.");
  }
  if (!Array.isArray(value.scriptNames) || value.scriptNames.length > 30 || !value.scriptNames.every(item => boundedText(item, 80))) {
    issue(issues, "PROJECT_PASSPORT_SCRIPTS", "scriptNames", "Script names must contain at most 30 bounded strings.");
  }

  if (value.currentPlan !== undefined) {
    const planResult = validateWorkspacePlan(value.currentPlan);
    if (!planResult.valid) issue(issues, "PROJECT_PASSPORT_PLAN", "currentPlan", "Current plan does not satisfy Workspace Plan v1.");
  }

  if (!Array.isArray(value.events) || value.events.length > 50) {
    issue(issues, "PROJECT_PASSPORT_EVENTS", "events", "Events must be an array with at most 50 entries.");
  } else {
    value.events.forEach((event, index) => {
      const path = "events[" + index + "]";
      if (!isRecord(event)) {
        issue(issues, "PROJECT_PASSPORT_EVENT", path, "Event must be an object.");
        return;
      }
      if (!onlyKeys(event, ["id", "type", "at", "summary"])) issue(issues, "PROJECT_PASSPORT_UNKNOWN_FIELD", path, "Unknown event field.");
      if (!boundedText(event.id, 100)) issue(issues, "PROJECT_PASSPORT_EVENT_ID", path + ".id", "Event ID must be bounded text.");
      if (event.type !== "analysis-refreshed") issue(issues, "PROJECT_PASSPORT_EVENT_TYPE", path + ".type", "Unknown event type.");
      if (!isIsoTimestamp(event.at)) issue(issues, "PROJECT_PASSPORT_EVENT_TIME", path + ".at", "Event time must be an ISO 8601 UTC timestamp.");
      if (!boundedText(event.summary, 300)) issue(issues, "PROJECT_PASSPORT_EVENT_SUMMARY", path + ".summary", "Event summary must be bounded text.");
    });
  }

  return { valid: issues.length === 0, issues };
}

/** Creates a privacy-minimized local snapshot. It never stores source content or declared commands. */
export function createProjectPassportSnapshot(input: CreateProjectPassportInput): ProjectPassportSnapshot {
  if (!boundedText(input.projectName, 160)) throw new Error("Project Passport requires a valid project name.");
  if (!/^[a-f0-9]{64}$/.test(input.workspaceFingerprint)) throw new Error("Project Passport requires a SHA-256 workspace fingerprint.");
  if (!isIsoTimestamp(input.now)) throw new Error("Project Passport timestamp must be ISO 8601 UTC.");
  if (!validateWorkspaceEvidence(input.evidence).valid) throw new Error("Project Passport evidence is invalid.");
  if (!validateWorkspacePlan(input.plan).valid) throw new Error("Project Passport plan is invalid.");

  const previous = input.previous &&
    validateProjectPassport(input.previous).valid &&
    input.previous.workspaceFingerprint === input.workspaceFingerprint
    ? input.previous
    : undefined;
  const revision = (previous?.revision ?? 0) + 1;
  const event: ProjectPassportEvent = {
    id: "revision-" + revision,
    type: "analysis-refreshed",
    at: input.now,
    summary: "Workspace evidence and declarative plan refreshed."
  };

  const snapshot: ProjectPassportSnapshot = {
    schemaVersion: "1",
    passportId: "sha256:" + input.workspaceFingerprint,
    workspaceFingerprint: input.workspaceFingerprint,
    projectName: input.projectName,
    createdAt: previous?.createdAt ?? input.now,
    updatedAt: input.now,
    revision,
    technologies: input.evidence.technologies.map(item => ({
      id: item.id,
      label: item.label,
      confidence: item.confidence,
      evidence: item.evidence.slice(0, 20)
    })),
    ciSystems: input.evidence.ciSystems.slice(0, 50),
    packageManager: input.evidence.packageManager,
    scriptNames: input.evidence.scripts.map(script => script.name).slice(0, 30),
    currentPlan: input.plan,
    events: [...(previous?.events ?? []).slice(-49), event]
  };

  const validation = validateProjectPassport(snapshot);
  if (!validation.valid) throw new Error("Generated Project Passport failed validation: " + validation.issues.map(item => item.code).join(", "));
  return snapshot;
}
