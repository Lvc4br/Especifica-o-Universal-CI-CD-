import { isAbsolute, relative, resolve, sep } from "node:path";

export interface ParsedLintDiagnostic {
  file: string;
  line: number;
  column: number;
  severity: "error" | "warning" | "info" | "hint";
  message: string;
  ruleId: string;
  tool?: string;
}

const MAX_REPORT_CHARS = 5 * 1024 * 1024;
const MAX_DIAGNOSTICS = 10_000;

export function parseLintReport(reportText: string, workspaceRoot: string): ParsedLintDiagnostic[] {
  if (reportText.length > MAX_REPORT_CHARS) throw new Error("Relatório de Lint excede 5 MiB.");
  const report: unknown = JSON.parse(reportText);
  if (!report || typeof report !== "object" || !Array.isArray((report as { results?: unknown }).results)) {
    throw new Error("Formato de relatório de Lint inválido.");
  }

  const root = resolve(workspaceRoot);
  const parsed: ParsedLintDiagnostic[] = [];
  for (const result of (report as { results: unknown[] }).results) {
    if (!result || typeof result !== "object") continue;
    const diagnostics = (result as { diagnostics?: unknown }).diagnostics;
    if (!Array.isArray(diagnostics)) continue;
    for (const item of diagnostics) {
      if (parsed.length >= MAX_DIAGNOSTICS) throw new Error("Relatório excede 10000 diagnósticos.");
      if (!item || typeof item !== "object") continue;
      const value = item as Record<string, unknown>;
      if (typeof value.file !== "string" || !value.file || value.file.includes("\\") || isAbsolute(value.file)) continue;
      const segments = value.file.split("/");
      if (segments.some(segment => !segment || segment === "." || segment === ".." || segment.includes(":") || [...segment].some(character => { const code = character.charCodeAt(0); return code < 32 || code === 127; }))) continue;
      const absolute = resolve(root, ...segments);
      const relativePath = relative(root, absolute);
      if (!relativePath || relativePath === ".." || relativePath.startsWith(".." + sep) || isAbsolute(relativePath)) continue;
      const line = Number.isSafeInteger(value.line) && Number(value.line) >= 1 && Number(value.line) <= 10_000_000 ? Number(value.line) : 1;
      const column = Number.isSafeInteger(value.column) && Number(value.column) >= 1 && Number(value.column) <= 10_000_000 ? Number(value.column) : 1;
      const severity = value.severity === "error" || value.severity === "warning" || value.severity === "info" || value.severity === "hint"
        ? value.severity : "warning";
      const message = typeof value.message === "string" ? value.message.slice(0, 2000) : "Diagnóstico sem mensagem.";
      const ruleId = typeof value.ruleId === "string" ? value.ruleId.slice(0, 128) : "LINT_UNKNOWN";
      parsed.push({
        file: relativePath.split(sep).join("/"),
        line,
        column,
        severity,
        message,
        ruleId,
        ...(typeof value.tool === "string" ? { tool: value.tool.slice(0, 64) } : {})
      });
    }
  }
  return parsed;
}

/** Extract the first structured report path from the CLI's stable report marker. */
export function extractLintReportPath(stdout: string): string | undefined {
  const match = /^Relatório:\s*(.+?)\s*$/im.exec(stdout);
  return match?.[1]?.trim() || undefined;
}
