import { validateQualityDiagnostic } from "./quality-diagnostic";
import type { QualityDiagnostic, QualitySeverity } from "./quality-diagnostic";

export interface QualityGatePolicy {
  schemaVersion: "1.0";
  blockOn: QualitySeverity[];
  failOnInvalidDiagnostics: true;
}

export interface QualityGateResult {
  validPolicy: boolean;
  passed: boolean;
  evaluatedAt: string;
  counts: Record<QualitySeverity, number>;
  suppressedCount: number;
  invalidDiagnosticIndexes: number[];
  blockingFindings: Array<{ index: number; ruleId: string; severity: QualitySeverity; message: string }>;
  issues: Array<{ code: string; path: string; message: string }>;
}

type UnknownRecord = Record<string, unknown>;

function isValidDateTime(value: string): boolean {
  const match = /^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2}):(\\d{2})(?:\\.(\\d{1,3}))?(Z|([+-])(\\d{2}):(\\d{2}))$/.exec(value);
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

const severities: readonly QualitySeverity[] = ["error", "warning", "info", "hint"];

/** Fail-closed policy evaluator. It never executes tools or project code. */
export function evaluateQualityGate(
  diagnostics: unknown,
  policy: unknown,
  evaluatedAt: string
): QualityGateResult {
  const issues: QualityGateResult["issues"] = [];
  const add = (code: string, path: string, message: string): void => { issues.push({ code, path, message }); };
  const counts: Record<QualitySeverity, number> = { error: 0, warning: 0, info: 0, hint: 0 };
  const invalidDiagnosticIndexes: number[] = [];
  const blockingFindings: QualityGateResult["blockingFindings"] = [];
  let suppressedCount = 0;

  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(evaluatedAt) || Number.isNaN(Date.parse(evaluatedAt))) {
    add("QUALITY_GATE_TIME", "evaluatedAt", "Evaluation time must be a valid date string.");
  }
  if (typeof policy !== "object" || policy === null || Array.isArray(policy)) {
    add("QUALITY_GATE_POLICY", "policy", "Quality gate policy must be an object.");
  }
  const policyRecord = policy as UnknownRecord;
  const allowedPolicyKeys = ["schemaVersion", "blockOn", "failOnInvalidDiagnostics"];
  if (typeof policy === "object" && policy !== null && !Array.isArray(policy)) {
    if (Object.keys(policyRecord).some(key => !allowedPolicyKeys.includes(key))) add("QUALITY_GATE_POLICY_FIELD", "policy", "Unknown policy field.");
    if (policyRecord.schemaVersion !== "1.0") add("QUALITY_GATE_POLICY_VERSION", "policy.schemaVersion", "Expected policy schema version 1.0.");
    if (!Array.isArray(policyRecord.blockOn) || policyRecord.blockOn.length === 0 ||
        policyRecord.blockOn.length > severities.length ||
        !policyRecord.blockOn.every(item => severities.includes(item as QualitySeverity)) ||
        new Set(policyRecord.blockOn).size !== policyRecord.blockOn.length) {
      add("QUALITY_GATE_POLICY_BLOCK_ON", "policy.blockOn", "blockOn must contain unique supported severities.");
    }
    if (policyRecord.failOnInvalidDiagnostics !== true) add("QUALITY_GATE_POLICY_FAIL_CLOSED", "policy.failOnInvalidDiagnostics", "Invalid diagnostics must always fail closed.");
  }
  if (!Array.isArray(diagnostics) || diagnostics.length > 10000) {
    add("QUALITY_GATE_DIAGNOSTICS", "diagnostics", "Diagnostics must be an array with at most 10000 entries.");
  }

  const validPolicy = issues.length === 0;
  if (validPolicy && Array.isArray(diagnostics)) {
    diagnostics.forEach((item, index) => {
      const validation = validateQualityDiagnostic(item);
      if (!validation.valid) {
        invalidDiagnosticIndexes.push(index);
        validation.issues.forEach(issue => add("QUALITY_GATE_INVALID_DIAGNOSTIC", "diagnostics[" + index + "]." + issue.path, issue.message));
        return;
      }
      const diagnostic = item as QualityDiagnostic;
      counts[diagnostic.severity] += 1;
      const expiry = diagnostic.suppression?.expiresAt;
      const isSuppressed = typeof expiry === "string" && Date.parse(expiry) > Date.parse(evaluatedAt);
      if (isSuppressed) {
        suppressedCount += 1;
        return;
      }
      if ((policyRecord.blockOn as QualitySeverity[]).includes(diagnostic.severity)) {
        blockingFindings.push({
          index,
          ruleId: diagnostic.ruleId,
          severity: diagnostic.severity,
          message: diagnostic.message
        });
      }
    });
  }

  const passed = validPolicy && invalidDiagnosticIndexes.length === 0 && blockingFindings.length === 0;
  return { validPolicy, passed, evaluatedAt, counts, suppressedCount, invalidDiagnosticIndexes, blockingFindings, issues };
}
