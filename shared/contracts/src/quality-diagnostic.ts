export type QualityCapability = "lint" | "code-analysis" | "structure" | "test" | "security" | "delivery";
export type QualitySeverity = "error" | "warning" | "info" | "hint";

export interface QualityDiagnostic {
  schemaVersion: "1.0";
  capability: QualityCapability;
  ruleId: string;
  severity: QualitySeverity;
  message: string;
  file?: string;
  line?: number;
  column?: number;
  tool?: string;
  toolVersion?: string;
  helpUri?: string;
  suggestion?: string;
  suppression?: {
    reason: string;
    expiresAt?: string;
  };
}

export interface QualityDiagnosticValidationResult {
  valid: boolean;
  issues: Array<{ code: string; path: string; message: string }>;
}

type UnknownRecord = Record<string, unknown>;

/** Strict RFC3339-like timestamp validation shared by diagnostics and gates. */
export function isValidQualityDateTime(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , zone, , offsetHourText, offsetMinuteText] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  const offsetHour = offsetHourText === undefined ? 0 : Number(offsetHourText);
  const offsetMinute = offsetMinuteText === undefined ? 0 : Number(offsetMinuteText);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59 ||
      offsetHour > 23 || offsetMinute > 59) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > daysInMonth) return false;
  return zone === "Z" || (zone !== undefined && Number.isFinite(Date.parse(value)));
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedText(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.length > 0 &&
    value.length <= maxLength && !/[\u0000-\u001f\u007f]/.test(value);
}

function safeRelativePath(value: unknown): value is string {
  if (!boundedText(value, 1024) || value.startsWith("/") ||
      /^[A-Za-z]:/.test(value) || value.includes("\\") || value.includes(":")) return false;
  return value.split("/").every(segment => segment.length > 0 && segment !== "." && segment !== "..");
}

/** Validate a normalized quality finding received from an untrusted adapter or report. */
export function validateQualityDiagnostic(value: unknown): QualityDiagnosticValidationResult {
  const issues: QualityDiagnosticValidationResult["issues"] = [];
  const add = (code: string, path: string, message: string): void => { issues.push({ code, path, message }); };
  if (!isRecord(value)) {
    add("QUALITY_DIAGNOSTIC_ROOT", "$", "Quality diagnostic must be an object.");
    return { valid: false, issues };
  }
  const allowed = ["schemaVersion", "capability", "ruleId", "severity", "message", "file", "line", "column", "tool", "toolVersion", "helpUri", "suggestion", "suppression"];
  if (Object.keys(value).some(key => !allowed.includes(key))) add("QUALITY_DIAGNOSTIC_UNKNOWN_FIELD", "$", "Unknown quality diagnostic field.");
  if (value.schemaVersion !== "1.0") add("QUALITY_DIAGNOSTIC_VERSION", "schemaVersion", "Expected schema version 1.0.");
  if (!["lint", "code-analysis", "structure", "test", "security", "delivery"].includes(String(value.capability))) add("QUALITY_DIAGNOSTIC_CAPABILITY", "capability", "Unsupported quality capability.");
  if (!boundedText(value.ruleId, 128) || !/^[A-Z][A-Z0-9_]*$/.test(String(value.ruleId))) add("QUALITY_DIAGNOSTIC_RULE", "ruleId", "Rule ID must be a stable uppercase identifier.");
  if (!["error", "warning", "info", "hint"].includes(String(value.severity))) add("QUALITY_DIAGNOSTIC_SEVERITY", "severity", "Unsupported severity.");
  if (!boundedText(value.message, 2000)) add("QUALITY_DIAGNOSTIC_MESSAGE", "message", "Message must be a bounded non-empty string.");
  if (value.file !== undefined && !safeRelativePath(value.file)) add("QUALITY_DIAGNOSTIC_FILE", "file", "File must be a safe project-relative path.");
  for (const field of ["line", "column"] as const) {
    const item = value[field];
    if (item !== undefined && (!Number.isSafeInteger(item) || Number(item) < 1 || Number(item) > 10_000_000)) {
      add("QUALITY_DIAGNOSTIC_LOCATION", field, field + " must be a positive safe integer.");
    }
    if (item !== undefined && value.file === undefined) add("QUALITY_DIAGNOSTIC_LOCATION_FILE", field, "A source location requires a file path.");
  }
  for (const field of ["tool", "toolVersion"] as const) {
    if (value[field] !== undefined && !boundedText(value[field], 160)) add("QUALITY_DIAGNOSTIC_TOOL", field, field + " must be a bounded string.");
  }
  if (value.helpUri !== undefined && (!boundedText(value.helpUri, 2048) || !/^https:\/\//i.test(String(value.helpUri)))) {
    add("QUALITY_DIAGNOSTIC_HELP_URI", "helpUri", "Help URI must be an HTTPS URL.");
  }
  if (value.suggestion !== undefined && !boundedText(value.suggestion, 2000)) add("QUALITY_DIAGNOSTIC_SUGGESTION", "suggestion", "Suggestion must be a bounded string.");
  if (value.suppression !== undefined) {
    if (!isRecord(value.suppression) || Object.keys(value.suppression).some(key => !["reason", "expiresAt"].includes(key)) ||
        !boundedText(value.suppression.reason, 1000)) {
      add("QUALITY_DIAGNOSTIC_SUPPRESSION", "suppression", "Suppression requires a bounded reason and only supported fields.");
    } else if (value.suppression.expiresAt !== undefined &&
        (typeof value.suppression.expiresAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value.suppression.expiresAt) || Number.isNaN(Date.parse(value.suppression.expiresAt)))) {
      add("QUALITY_DIAGNOSTIC_SUPPRESSION_EXPIRY", "suppression.expiresAt", "Suppression expiry must be a valid date string.");
    }
  }
  return { valid: issues.length === 0, issues };
}
