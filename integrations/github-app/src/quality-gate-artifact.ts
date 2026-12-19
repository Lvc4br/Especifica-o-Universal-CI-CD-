import type { LeasedPipelineJob } from "./lease-store.js";

export interface TrustedQualityGateArtifact {
  schemaVersion: "1.0";
  provenance: {
    jobId: string;
    repository: string;
    pullRequestNumber: number;
    headSha: string;
    leaseOwner: string;
    leaseGeneration: number;
    runId: string;
    producedAt: string;
  };
  gate: {
    validPolicy: true;
    passed: boolean;
    evaluatedAt: string;
    counts: { error: number; warning: number; info: number; hint: number };
    suppressedCount: number;
    invalidDiagnosticIndexes: number[];
    blockingFindings: Array<{
      index: number;
      ruleId: string;
      severity: "error" | "warning" | "info" | "hint";
      message: string;
    }>;
    issues: Array<{ code: string; path: string; message: string }>;
  };
  diagnostics: unknown[];
}

export interface QualityGateArtifactValidation {
  valid: boolean;
  issues: string[];
  artifact?: TrustedQualityGateArtifact;
}

const MAX_ARTIFACT_BYTES = 5 * 1024 * 1024;
const MAX_DIAGNOSTICS = 10_000;
const severities = ["error", "warning", "info", "hint"] as const;

/**
 * Validates that a final Quality Gate artifact is bound to the exact durable
 * job and fencing lease that produced it. The caller must obtain the artifact
 * through an authenticated worker-to-control-plane channel; these metadata
 * checks do not authenticate an arbitrary file supplied by a pull request.
 */
export function validateTrustedQualityGateArtifact(
  value: unknown,
  expected: {
    job: Pick<LeasedPipelineJob, "id" | "repository" | "pullRequestNumber" | "headSha" | "leaseOwner" | "leaseGeneration">;
    terminalState: "success" | "failure";
  }
): QualityGateArtifactValidation {
  const issues: string[] = [];
  const fail = (message: string): void => { issues.push(message); };
  if (!isRecord(value)) return { valid: false, issues: ["Artifact root must be an object"] };

  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return { valid: false, issues: ["Artifact must be JSON-serializable"] };
  }
  if (typeof serialized !== "string" || Buffer.byteLength(serialized, "utf8") > MAX_ARTIFACT_BYTES) {
    return { valid: false, issues: ["Artifact exceeds the 5 MiB limit"] };
  }
  if (Object.keys(value).some(key => !["schemaVersion", "provenance", "gate", "diagnostics"].includes(key))) {
    fail("Artifact contains unknown top-level fields");
  }
  if (value.schemaVersion !== "1.0") fail("Artifact schemaVersion must be 1.0");
  if (!isRecord(value.provenance)) {
    fail("Artifact provenance must be an object");
  } else {
    const p = value.provenance;
    const job = expected?.job;
    if (!job || typeof job !== "object") {
      fail("Expected leased job context is required");
    } else {
      if (p.jobId !== job.id) fail("Artifact jobId does not match the leased job");
      if (typeof p.repository !== "string" || p.repository.toLowerCase() !== job.repository.toLowerCase()) {
        fail("Artifact repository does not match the leased job");
      }
      if (p.pullRequestNumber !== job.pullRequestNumber) fail("Artifact pull request does not match the leased job");
      if (typeof p.headSha !== "string" || p.headSha.toLowerCase() !== job.headSha.toLowerCase()) {
        fail("Artifact head SHA does not match the leased job");
      }
      if (p.leaseOwner !== job.leaseOwner) fail("Artifact lease owner does not match the current worker");
      if (p.leaseGeneration !== job.leaseGeneration) fail("Artifact lease generation is stale");
    }
    if (typeof p.runId !== "string" || !/^[a-f0-9]{32}$/i.test(p.runId)) {
      fail("Artifact runId must be a 32-character execution identifier");
    }
    if (!isTimestamp(p.producedAt)) fail("Artifact producedAt must be a valid RFC3339 timestamp");
  }

  if (expected?.terminalState !== "success" && expected?.terminalState !== "failure") {
    fail("A terminal job state is required");
  }
  if (!Array.isArray(value.diagnostics) || value.diagnostics.length > MAX_DIAGNOSTICS) {
    fail("Artifact diagnostics must contain at most 10000 entries");
  }
  if (!isRecord(value.gate)) {
    fail("Artifact gate must be an object");
  } else {
    validateGate(value.gate, Array.isArray(value.diagnostics) ? value.diagnostics : [], fail);
    if (typeof value.gate.passed === "boolean" &&
        expected?.terminalState &&
        value.gate.passed !== (expected.terminalState === "success")) {
      fail("Quality Gate decision does not match the durable terminal job state");
    }
  }

  return issues.length === 0
    ? { valid: true, issues, artifact: value as unknown as TrustedQualityGateArtifact }
    : { valid: false, issues };
}

function validateGate(
  gate: Record<string, unknown>,
  diagnostics: unknown[],
  fail: (message: string) => void
): void {
  const allowed = [
    "validPolicy", "passed", "evaluatedAt", "counts", "suppressedCount",
    "invalidDiagnosticIndexes", "blockingFindings", "issues"
  ];
  if (Object.keys(gate).some(key => !allowed.includes(key))) fail("Quality Gate contains unknown fields");
  if (gate.validPolicy !== true) fail("Quality Gate policy must be valid");
  if (typeof gate.passed !== "boolean") fail("Quality Gate passed must be boolean");
  if (!isTimestamp(gate.evaluatedAt)) fail("Quality Gate evaluatedAt must be a valid RFC3339 timestamp");
  const counts = gate.counts;
  const actualCounts = { error: 0, warning: 0, info: 0, hint: 0 };
  const actualInvalidIndexes: number[] = [];
  diagnostics.forEach((diagnostic, index) => {
    if (!isValidArtifactDiagnostic(diagnostic)) {
      actualInvalidIndexes.push(index);
      return;
    }
    actualCounts[diagnostic.severity] += 1;
  });
  if (!isRecord(counts) ||
      Object.keys(counts).length !== 4 ||
      !severities.every(key => Number.isSafeInteger(counts[key]) && Number(counts[key]) >= 0)) {
    fail("Quality Gate severity counts are malformed");
  } else if (severities.some(key => counts[key] !== actualCounts[key])) {
    fail("Quality Gate severity counts do not match source diagnostics");
  }
  const declaredInvalidIndexes = gate.invalidDiagnosticIndexes;
  if (Array.isArray(declaredInvalidIndexes) &&
      (declaredInvalidIndexes.length !== actualInvalidIndexes.length ||
       actualInvalidIndexes.some(index => !declaredInvalidIndexes.includes(index)))) {
    fail("Quality Gate invalid diagnostic indexes do not match source diagnostics");
  }
  if (!Number.isSafeInteger(gate.suppressedCount) || Number(gate.suppressedCount) < 0) {
    fail("Quality Gate suppressedCount is malformed");
  }
  if (!Array.isArray(gate.invalidDiagnosticIndexes) ||
      gate.invalidDiagnosticIndexes.some(index => !Number.isSafeInteger(index) || index < 0 || index >= diagnostics.length) ||
      new Set(gate.invalidDiagnosticIndexes).size !== gate.invalidDiagnosticIndexes.length) {
    fail("Quality Gate invalid diagnostic indexes are malformed");
  }
  if (!Array.isArray(gate.blockingFindings)) {
    fail("Quality Gate blockingFindings must be an array");
  } else {
    const seen = new Set<number>();
    for (const finding of gate.blockingFindings) {
      if (!isRecord(finding) || !Number.isSafeInteger(finding.index) ||
          Number(finding.index) < 0 || Number(finding.index) >= diagnostics.length ||
          typeof finding.ruleId !== "string" || !/^[A-Z][A-Z0-9_]{0,127}$/.test(finding.ruleId) ||
          !severities.includes(finding.severity as typeof severities[number]) ||
          typeof finding.message !== "string" || finding.message.length > 2000) {
        fail("Quality Gate blocking finding is malformed");
        continue;
      }
      const index = Number(finding.index);
      if (seen.has(index)) fail("Quality Gate contains duplicate blocking finding indexes");
      seen.add(index);
      const diagnostic = diagnostics[index];
      if (!isRecord(diagnostic) || diagnostic.ruleId !== finding.ruleId ||
          diagnostic.severity !== finding.severity || diagnostic.message !== finding.message) {
        fail("Quality Gate finding does not match its source diagnostic");
      }
    }
  }
  if (!Array.isArray(gate.issues) || gate.issues.length > MAX_DIAGNOSTICS ||
      gate.issues.some(item => !isRecord(item) ||
        typeof item.code !== "string" || item.code.length > 128 ||
        typeof item.path !== "string" || item.path.length > 1024 ||
        typeof item.message !== "string" || item.message.length > 2000)) {
    fail("Quality Gate issues are malformed");
  }
  if (typeof gate.passed === "boolean" && Array.isArray(gate.invalidDiagnosticIndexes) &&
      Array.isArray(gate.blockingFindings) &&
      gate.passed !== (gate.invalidDiagnosticIndexes.length === 0 && gate.blockingFindings.length === 0)) {
    fail("Quality Gate passed flag contradicts its findings");
  }
}


function isValidArtifactDiagnostic(value: unknown): value is Record<string, unknown> & {
  severity: typeof severities[number];
} {
  if (!isRecord(value)) return false;
  const allowed = ["schemaVersion", "capability", "ruleId", "severity", "message", "file", "line", "column", "tool", "toolVersion", "helpUri", "suggestion", "suppression"];
  if (Object.keys(value).some(key => !allowed.includes(key)) || value.schemaVersion !== "1.0") return false;
  if (!["lint", "code-analysis", "structure", "build", "test", "security", "delivery"].includes(String(value.capability))) return false;
  if (typeof value.ruleId !== "string" || value.ruleId.length < 1 || value.ruleId.length > 128 || !/^[A-Z][A-Z0-9_]*$/.test(value.ruleId)) return false;
  if (!severities.includes(value.severity as typeof severities[number])) return false;
  if (!boundedText(value.message, 2000)) return false;
  if (value.file !== undefined && !safeRelativePath(value.file)) return false;
  for (const field of ["line", "column"] as const) {
    const item = value[field];
    if (item !== undefined && (!Number.isSafeInteger(item) || Number(item) < 1 || Number(item) > 10_000_000)) return false;
    if (item !== undefined && value.file === undefined) return false;
  }
  for (const field of ["tool", "toolVersion"] as const) {
    if (value[field] !== undefined && !boundedText(value[field], 160)) return false;
  }
  if (value.helpUri !== undefined && (!boundedText(value.helpUri, 2048) || !/^https:\/\//i.test(String(value.helpUri)))) return false;
  if (value.suggestion !== undefined && !boundedText(value.suggestion, 2000)) return false;
  if (value.suppression !== undefined) {
    if (!isRecord(value.suppression) ||
        Object.keys(value.suppression).some(key => !["reason", "expiresAt"].includes(key)) ||
        !boundedText(value.suppression.reason, 1000)) return false;
    if (value.suppression.expiresAt !== undefined &&
        (typeof value.suppression.expiresAt !== "string" || !isTimestamp(value.suppression.expiresAt))) return false;
  }
  return true;
}

function boundedText(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length > 0 &&
    value.length <= maxLength && !/[\u0000-\u001f\u007f]/.test(value);
}

function safeRelativePath(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > 1024 ||
      value.startsWith("/") || /^[A-Za-z]:/.test(value) || value.includes("\\") || value.includes(":")) return false;
  return value.split("/").every(segment => segment.length > 0 && segment !== "." && segment !== "..");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , zone, , offsetHourText, offsetMinuteText] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  const offsetHour = offsetHourText === undefined ? 0 : Number(offsetHourText);
  const offsetMinute = offsetMinuteText === undefined ? 0 : Number(offsetMinuteText);
  if (year < 1 || month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59 ||
      offsetHour > 23 || offsetMinute > 59) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > daysInMonth) return false;
  return zone === "Z" || (zone !== undefined && Number.isFinite(Date.parse(value)));
}
