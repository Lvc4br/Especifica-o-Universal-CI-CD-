import type { CheckRunLifecyclePayload } from "./check-run-lifecycle.js";

export interface QualityGateCheckRunInput {
  gate: {
    passed: boolean;
    evaluatedAt: string;
    counts: { error: number; warning: number; info: number; hint: number };
    suppressedCount: number;
    blockingFindings: Array<{
      index: number;
      ruleId: string;
      severity: "error" | "warning" | "info" | "hint";
      message: string;
    }>;
    invalidDiagnosticIndexes: number[];
    issues: Array<{ code: string; path: string; message: string }>;
  };
  diagnostics: unknown[];
}

export type CheckRunAnnotation = {
  path: string;
  start_line: number;
  end_line: number;
  start_column?: number;
  end_column?: number;
  annotation_level: "notice" | "warning" | "failure";
  title: string;
  message: string;
};

const MAX_ANNOTATIONS = 50;
const MAX_SUMMARY_LENGTH = 65_000;

/**
 * Converts a validated Quality Gate result and its diagnostics into the
 * bounded output accepted by GitHub Checks. It is a pure formatter: it does
 * not publish, authorize execution, or trust paths from diagnostics.
 */
export function buildQualityGateCheckRunOutput(
  input: QualityGateCheckRunInput
): CheckRunLifecyclePayload["output"] {
  if (!input || typeof input !== "object" || !input.gate || !Array.isArray(input.diagnostics)) {
    throw new TypeError("Quality Gate input must include a gate result and diagnostics array");
  }
  const { gate, diagnostics } = input;
  if (typeof gate.passed !== "boolean" || !Number.isFinite(Date.parse(gate.evaluatedAt)) ||
      !gate.counts || !["error", "warning", "info", "hint"].every(key =>
        Number.isSafeInteger(gate.counts[key as keyof typeof gate.counts]) &&
        gate.counts[key as keyof typeof gate.counts] >= 0) ||
      !Number.isSafeInteger(gate.suppressedCount) || gate.suppressedCount < 0 ||
      !Array.isArray(gate.blockingFindings) || !Array.isArray(gate.invalidDiagnosticIndexes) ||
      !Array.isArray(gate.issues)) {
    throw new TypeError("Quality Gate result is malformed");
  }

  const annotations: CheckRunAnnotation[] = [];
  let eligibleAnnotationCount = 0;
  for (const finding of gate.blockingFindings) {
    if (!finding || !Number.isSafeInteger(finding.index) || finding.index < 0 ||
        finding.index >= diagnostics.length) continue;
    const diagnostic = diagnostics[finding.index];
    if (!diagnostic || typeof diagnostic !== "object" || Array.isArray(diagnostic)) continue;
    const item = diagnostic as Record<string, unknown>;
    if (typeof item.file !== "string" || !isSafeRelativePath(item.file) ||
        !Number.isSafeInteger(item.line) || (item.line as number) < 1 ||
        !["error", "warning", "info", "hint"].includes(String(item.severity)) ||
        item.severity !== finding.severity || item.ruleId !== finding.ruleId) continue;
    eligibleAnnotationCount += 1;
    if (annotations.length >= MAX_ANNOTATIONS) continue;
    const severity = item.severity as "error" | "warning" | "info" | "hint";
    const column = Number.isSafeInteger(item.column) && (item.column as number) > 0
      ? item.column as number : undefined;
    const message = boundedMessage(item.message);
    annotations.push({
      path: item.file,
      start_line: item.line as number,
      end_line: item.line as number,
      ...(column ? { start_column: column, end_column: column } : {}),
      annotation_level: severity === "error" ? "failure" : severity === "warning" ? "warning" : "notice",
      title: typeof item.ruleId === "string" ? item.ruleId.slice(0, 255) : "Quality finding",
      message
    });
  }

  const { error, warning, info, hint } = gate.counts;
  const lines = [
    gate.passed ? "Quality Gate aprovado." : "Quality Gate bloqueado.",
    "",
    `Avaliado em: ${gate.evaluatedAt}`,
    `Diagnósticos: ${error} erros, ${warning} avisos, ${info} informações e ${hint} sugestões.`,
    `Supressões ativas: ${gate.suppressedCount}.`,
    `Achados bloqueantes: ${gate.blockingFindings.length}.`
  ];
  if (gate.invalidDiagnosticIndexes.length > 0) {
    lines.push(`Diagnósticos inválidos: ${gate.invalidDiagnosticIndexes.length}; a política fail-closed foi aplicada.`);
  }
  if (gate.issues.length > 0) {
    lines.push(`Problemas de validação da política/entrada: ${gate.issues.length}.`);
  }
  if (eligibleAnnotationCount > annotations.length) {
    lines.push(`Anotações exibidas limitadas a ${MAX_ANNOTATIONS} de ${eligibleAnnotationCount} achados com localização válida.`);
  }
  const omittedLocations = gate.blockingFindings.length - eligibleAnnotationCount;
  if (omittedLocations > 0) {
    lines.push(`${omittedLocations} achados bloqueantes não geraram anotação porque não puderam ser vinculados com segurança ao diagnóstico original.`);
  }
  const summary = lines.join("\n").slice(0, MAX_SUMMARY_LENGTH);
  return {
    title: gate.passed ? "Quality Gate aprovado" : "Quality Gate bloqueado",
    summary,
    ...(annotations.length > 0 ? { annotations } : {})
  };
}

function isSafeRelativePath(value: string): boolean {
  return value.length <= 1024 && !value.startsWith("/") && !value.includes("\\") &&
    !/^[A-Za-z]:/.test(value) &&
    value.split("/").every(segment => segment.length > 0 && segment !== "." && segment !== ".." &&
      !/[\u0000-\u001f\u007f:]/.test(segment));
}

function boundedMessage(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) return "Quality finding (message unavailable)";
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").slice(0, 64_000);
}
