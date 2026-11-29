import {
  validateWorkspaceEvidence,
  type WorkspaceEvidenceSnapshot
} from "./workspace-evidence";

export interface ProjectPassportSnapshot {
  snapshotId: string;
  capturedAt: string;
  evidence: WorkspaceEvidenceSnapshot;
}

export interface ProjectPassportHistoryEntry {
  snapshotId: string;
  capturedAt: string;
  technologyIds: string[];
  ciSystems: string[];
  packageManager?: string;
  filesInspected: number;
  warningCount: number;
}

export interface ProjectPassport {
  schemaVersion: "1.0";
  kind: "universal-project-passport";
  passportId: string;
  project: {
    name: string;
    workspaceFolderName: string;
  };
  source: "local-workspace";
  createdAt: string;
  updatedAt: string;
  revision: number;
  currentSnapshot: ProjectPassportSnapshot;
  history: ProjectPassportHistoryEntry[];
  assessment: {
    status: "not-assessed";
  };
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
  passportId: string;
  snapshotId: string;
  projectName: string;
  workspaceFolderName: string;
  capturedAt: string;
  evidence: WorkspaceEvidenceSnapshot;
}

export interface RefreshProjectPassportInput {
  snapshotId: string;
  capturedAt: string;
  evidence: WorkspaceEvidenceSnapshot;
}

export interface ProjectPassportMutationResult {
  success: boolean;
  passport?: ProjectPassport;
  issues: ProjectPassportIssue[];
}

type UnknownRecord = Record<string, unknown>;
const MAX_HISTORY = 50;
const PASSPORT_ID = /^passport_[a-f0-9-]{36}$/;
const SNAPSHOT_ID = /^snapshot_[a-f0-9-]{36}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value: UnknownRecord, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}

function boundedText(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length > 0 &&
    value.length <= maxLength && !/[\u0000-\u001f\u007f]/.test(value);
}

function validTimestamp(value: unknown): value is string {
  return typeof value === "string" && ISO_UTC.test(value) && Number.isFinite(Date.parse(value));
}

function addIssue(issues: ProjectPassportIssue[], code: string, path: string, message: string): void {
  issues.push({ code, path, message });
}

function summarize(snapshot: ProjectPassportSnapshot): ProjectPassportHistoryEntry {
  return {
    snapshotId: snapshot.snapshotId,
    capturedAt: snapshot.capturedAt,
    technologyIds: snapshot.evidence.technologies.map(item => item.id).sort(),
    ciSystems: [...snapshot.evidence.ciSystems].sort(),
    ...(snapshot.evidence.packageManager !== undefined ? { packageManager: snapshot.evidence.packageManager } : {}),
    filesInspected: snapshot.evidence.filesInspected,
    warningCount: snapshot.evidence.warnings.length
  };
}

function validateSnapshot(value: unknown, issues: ProjectPassportIssue[], path: string): value is ProjectPassportSnapshot {
  if (!isRecord(value) || !onlyKeys(value, ["snapshotId", "capturedAt", "evidence"]) ||
      typeof value.snapshotId !== "string" || !SNAPSHOT_ID.test(value.snapshotId) ||
      !validTimestamp(value.capturedAt) || !isRecord(value.evidence)) {
    addIssue(issues, "PROJECT_PASSPORT_SNAPSHOT", path, "Snapshot requires a valid ID, UTC timestamp and workspace evidence.");
    return false;
  }
  const evidence = validateWorkspaceEvidence(value.evidence);
  if (!evidence.valid) {
    for (const issue of evidence.issues) {
      addIssue(issues, issue.code, path + ".evidence." + issue.path, issue.message);
    }
  }
  return evidence.valid;
}

/** Validate a local, metadata-only Project Passport. No project files are read or executed. */
export function validateProjectPassport(value: unknown): ProjectPassportValidationResult {
  const issues: ProjectPassportIssue[] = [];
  if (!isRecord(value)) {
    addIssue(issues, "PROJECT_PASSPORT_ROOT", "$", "Project Passport must be an object.");
    return { valid: false, issues };
  }

  if (!onlyKeys(value, ["schemaVersion", "kind", "passportId", "project", "source", "createdAt", "updatedAt", "revision", "currentSnapshot", "history", "assessment"])) {
    addIssue(issues, "PROJECT_PASSPORT_UNKNOWN_FIELD", "$", "Unknown Project Passport field.");
  }
  if (value.schemaVersion !== "1.0") addIssue(issues, "PROJECT_PASSPORT_VERSION", "schemaVersion", 'Expected schema version "1.0".');
  if (value.kind !== "universal-project-passport") addIssue(issues, "PROJECT_PASSPORT_KIND", "kind", "Unknown Project Passport kind.");
  if (typeof value.passportId !== "string" || !PASSPORT_ID.test(value.passportId)) {
    addIssue(issues, "PROJECT_PASSPORT_ID", "passportId", "Passport ID must be a generated passport UUID.");
  }
  if (value.source !== "local-workspace") addIssue(issues, "PROJECT_PASSPORT_SOURCE", "source", "Only local-workspace passports are supported in v1.");
  if (!validTimestamp(value.createdAt)) addIssue(issues, "PROJECT_PASSPORT_CREATED_AT", "createdAt", "createdAt must be an ISO-8601 UTC timestamp.");
  if (!validTimestamp(value.updatedAt)) addIssue(issues, "PROJECT_PASSPORT_UPDATED_AT", "updatedAt", "updatedAt must be an ISO-8601 UTC timestamp.");
  if (!Number.isInteger(value.revision) || Number(value.revision) < 1 || Number(value.revision) > 1_000_000_000) {
    addIssue(issues, "PROJECT_PASSPORT_REVISION", "revision", "revision must be an integer between 1 and 1000000000.");
  }

  if (!isRecord(value.project) || !onlyKeys(value.project, ["name", "workspaceFolderName"]) ||
      !boundedText(value.project.name, 160) ||
      !boundedText(value.project.workspaceFolderName, 120) ||
      value.project.workspaceFolderName === "." || value.project.workspaceFolderName === ".." ||
      String(value.project.workspaceFolderName).includes("/") ||
      String(value.project.workspaceFolderName).includes("\\")) {
    addIssue(issues, "PROJECT_PASSPORT_PROJECT", "project", "Project identity requires a bounded name and folder display name, not an absolute path.");
  }

  const currentValid = validateSnapshot(value.currentSnapshot, issues, "currentSnapshot");
  if (!Array.isArray(value.history) || value.history.length > MAX_HISTORY) {
    addIssue(issues, "PROJECT_PASSPORT_HISTORY", "history", "History must contain at most 50 summary entries.");
  } else {
    if (Number.isInteger(value.revision) && Number(value.revision) < value.history.length + 1) {
      addIssue(issues, "PROJECT_PASSPORT_REVISION_HISTORY", "revision", "Revision must be at least the number of retained snapshots plus one.");
    }
    const ids = new Set<string>();
    if (isRecord(value.currentSnapshot) && typeof value.currentSnapshot.snapshotId === "string") ids.add(value.currentSnapshot.snapshotId);
    let newestCapturedAt = isRecord(value.currentSnapshot) && validTimestamp(value.currentSnapshot.capturedAt)
      ? Date.parse(value.currentSnapshot.capturedAt)
      : Number.POSITIVE_INFINITY;
    value.history.forEach((entry, index) => {
      const path = "history[" + index + "]";
      if (!isRecord(entry) || !onlyKeys(entry, ["snapshotId", "capturedAt", "technologyIds", "ciSystems", "packageManager", "filesInspected", "warningCount"]) ||
          typeof entry.snapshotId !== "string" || !SNAPSHOT_ID.test(entry.snapshotId) || ids.has(entry.snapshotId) ||
          !validTimestamp(entry.capturedAt) ||
          !Array.isArray(entry.technologyIds) || entry.technologyIds.length > 100 ||
          !entry.technologyIds.every(item => boundedText(item, 80)) ||
          new Set(entry.technologyIds).size !== entry.technologyIds.length ||
          !Array.isArray(entry.ciSystems) || entry.ciSystems.length > 50 ||
          !entry.ciSystems.every(item => boundedText(item, 100)) ||
          (entry.packageManager !== undefined && !boundedText(entry.packageManager, 100)) ||
          !Number.isInteger(entry.filesInspected) || Number(entry.filesInspected) < 0 || Number(entry.filesInspected) > 10000 ||
          !Number.isInteger(entry.warningCount) || Number(entry.warningCount) < 0 || Number(entry.warningCount) > 100) {
        addIssue(issues, "PROJECT_PASSPORT_HISTORY_ENTRY", path, "History entry is malformed, duplicated or exceeds its limits.");
        return;
      }
      const capturedAt = Date.parse(entry.capturedAt);
      if (capturedAt > newestCapturedAt) {
        addIssue(issues, "PROJECT_PASSPORT_HISTORY_ORDER", path + ".capturedAt", "History must be ordered newest-first and cannot be newer than the current snapshot.");
      }
      newestCapturedAt = Math.min(newestCapturedAt, capturedAt);
      ids.add(entry.snapshotId);
    });
  }

  if (!isRecord(value.assessment) || !onlyKeys(value.assessment, ["status"]) || value.assessment.status !== "not-assessed") {
    addIssue(issues, "PROJECT_PASSPORT_ASSESSMENT", "assessment", "V1 passports must explicitly remain not-assessed.");
  }

  if (validTimestamp(value.createdAt) && validTimestamp(value.updatedAt) &&
      Date.parse(value.updatedAt) < Date.parse(value.createdAt)) {
    addIssue(issues, "PROJECT_PASSPORT_TIME_ORDER", "updatedAt", "updatedAt cannot be earlier than createdAt.");
  }
  if (currentValid && validTimestamp(value.createdAt) && isRecord(value.currentSnapshot) &&
      validTimestamp(value.currentSnapshot.capturedAt) &&
      Date.parse(value.currentSnapshot.capturedAt) < Date.parse(value.createdAt)) {
    addIssue(issues, "PROJECT_PASSPORT_SNAPSHOT_BEFORE_CREATION", "currentSnapshot.capturedAt", "Current snapshot cannot predate passport creation.");
  }
  if (currentValid && validTimestamp(value.updatedAt) && isRecord(value.currentSnapshot) &&
      validTimestamp(value.currentSnapshot.capturedAt) &&
      Date.parse(value.updatedAt) < Date.parse(value.currentSnapshot.capturedAt)) {
    addIssue(issues, "PROJECT_PASSPORT_SNAPSHOT_TIME", "updatedAt", "updatedAt cannot be earlier than the current snapshot.");
  }

  return { valid: issues.length === 0, issues };
}

export function createProjectPassport(input: CreateProjectPassportInput): ProjectPassportMutationResult {
  const issues: ProjectPassportIssue[] = [];
  if (!PASSPORT_ID.test(input.passportId)) addIssue(issues, "PROJECT_PASSPORT_ID", "passportId", "A generated passport UUID is required.");
  if (!SNAPSHOT_ID.test(input.snapshotId)) addIssue(issues, "PROJECT_PASSPORT_SNAPSHOT_ID", "snapshotId", "A generated snapshot UUID is required.");
  if (!boundedText(input.projectName, 160)) addIssue(issues, "PROJECT_PASSPORT_PROJECT_NAME", "projectName", "Project name must be a bounded non-empty string.");
  if (!boundedText(input.workspaceFolderName, 120) || input.workspaceFolderName === "." || input.workspaceFolderName === ".." ||
      input.workspaceFolderName.includes("/") || input.workspaceFolderName.includes("\\")) {
    addIssue(issues, "PROJECT_PASSPORT_FOLDER_NAME", "workspaceFolderName", "Folder name must be a display label, not a path.");
  }
  if (!validTimestamp(input.capturedAt)) addIssue(issues, "PROJECT_PASSPORT_CAPTURED_AT", "capturedAt", "capturedAt must be an ISO-8601 UTC timestamp.");
  const evidence = validateWorkspaceEvidence(input.evidence);
  if (!evidence.valid) {
    for (const issue of evidence.issues) addIssue(issues, issue.code, "evidence." + issue.path, issue.message);
  }
  if (issues.length) return { success: false, issues };

  const passport: ProjectPassport = {
    schemaVersion: "1.0",
    kind: "universal-project-passport",
    passportId: input.passportId,
    project: { name: input.projectName, workspaceFolderName: input.workspaceFolderName },
    source: "local-workspace",
    createdAt: input.capturedAt,
    updatedAt: input.capturedAt,
    revision: 1,
    currentSnapshot: {
      snapshotId: input.snapshotId,
      capturedAt: input.capturedAt,
      evidence: input.evidence
    },
    history: [],
    assessment: { status: "not-assessed" }
  };
  const validation = validateProjectPassport(passport);
  if (!validation.valid) return { success: false, issues: validation.issues };
  return { success: true, passport, issues: [] };
}

export function refreshProjectPassport(
  passportValue: unknown,
  input: RefreshProjectPassportInput
): ProjectPassportMutationResult {
  const currentValidation = validateProjectPassport(passportValue);
  if (!currentValidation.valid || !isRecord(passportValue)) {
    return { success: false, issues: currentValidation.issues };
  }

  const issues: ProjectPassportIssue[] = [];
  if (!SNAPSHOT_ID.test(input.snapshotId)) addIssue(issues, "PROJECT_PASSPORT_SNAPSHOT_ID", "snapshotId", "A generated snapshot UUID is required.");
  if (!validTimestamp(input.capturedAt)) addIssue(issues, "PROJECT_PASSPORT_CAPTURED_AT", "capturedAt", "capturedAt must be an ISO-8601 UTC timestamp.");
  const evidence = validateWorkspaceEvidence(input.evidence);
  if (!evidence.valid) {
    for (const issue of evidence.issues) addIssue(issues, issue.code, "evidence." + issue.path, issue.message);
  }
  const currentSnapshot = passportValue.currentSnapshot as ProjectPassportSnapshot;
  const existingIds = new Set<string>([currentSnapshot.snapshotId]);
  for (const entry of passportValue.history as ProjectPassportHistoryEntry[]) existingIds.add(entry.snapshotId);
  if (existingIds.has(input.snapshotId)) addIssue(issues, "PROJECT_PASSPORT_DUPLICATE_SNAPSHOT", "snapshotId", "Snapshot IDs must be unique within a passport.");
  if (validTimestamp(input.capturedAt) && Date.parse(input.capturedAt) < Date.parse(currentSnapshot.capturedAt)) {
    addIssue(issues, "PROJECT_PASSPORT_TIME_ORDER", "capturedAt", "A refreshed snapshot cannot predate the current snapshot.");
  }
  if (Number(passportValue.revision) >= 1_000_000_000) {
    addIssue(issues, "PROJECT_PASSPORT_REVISION_LIMIT", "revision", "Passport revision limit reached.");
  }
  if (issues.length) return { success: false, issues };

  const next: ProjectPassport = {
    ...(passportValue as unknown as ProjectPassport),
    updatedAt: input.capturedAt,
    revision: Number(passportValue.revision) + 1,
    currentSnapshot: {
      snapshotId: input.snapshotId,
      capturedAt: input.capturedAt,
      evidence: input.evidence
    },
    history: [summarize(currentSnapshot), ...(passportValue.history as ProjectPassportHistoryEntry[])].slice(0, MAX_HISTORY),
    assessment: { status: "not-assessed" }
  };
  const validation = validateProjectPassport(next);
  if (!validation.valid) return { success: false, issues: validation.issues };
  return { success: true, passport: next, issues: [] };
}
