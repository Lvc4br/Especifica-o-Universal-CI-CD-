import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";

export interface QualityGateSummary {
  status: "passed" | "blocked";
  evaluatedAt: string;
  diagnosticsCount: number;
  blockingCount: number;
  suppressedCount: number;
  counts: { error: number; warning: number; info: number; hint: number };
  capabilities: Array<{
    capability: string;
    diagnosticsCount: number;
    blockingCount: number;
    suppressedCount: number;
    counts: { error: number; warning: number; info: number; hint: number };
  }>;
  diagnosticDetails: {
    total: number;
    truncated: boolean;
    items: Array<{
      capability: string;
      severity: "error" | "warning" | "info" | "hint";
      ruleId: string;
      message: string;
      file?: string;
      line?: number;
      column?: number;
      tool?: string;
      blocking: boolean;
      suppressed: boolean;
    }>;
  };
}

const MAX_REPORT_BYTES = 1024 * 1024;
const MAX_RUN_DIRECTORIES = 10_000;

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) <= 10000;
}

export function readLatestQualityGateSummary(projectRoot: string): QualityGateSummary | undefined {
  try {
    const root = resolve(projectRoot);
    const cicdPath = join(root, ".cicd");
    const runsPath = join(cicdPath, "runs");
    const cicdStat = lstatSync(cicdPath);
    const runsStat = lstatSync(runsPath);
    if (!cicdStat.isDirectory() || cicdStat.isSymbolicLink() ||
        !runsStat.isDirectory() || runsStat.isSymbolicLink()) return undefined;

    const runEntries = readdirSync(runsPath, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.isSymbolicLink());
    // Never select an arbitrary subset: doing so could display an older gate result
    // while silently missing the newest run. Fail closed when the bounded scan is exceeded.
    if (runEntries.length > MAX_RUN_DIRECTORIES) return undefined;

    const candidates = runEntries
      .map(entry => {
        const directory = join(runsPath, entry.name);
        const stat = lstatSync(directory);
        return { directory, modifiedAt: stat.mtimeMs, isDirectory: stat.isDirectory() && !stat.isSymbolicLink() };
      })
      .filter(entry => entry.isDirectory)
      .sort((a, b) => b.modifiedAt - a.modifiedAt);

    let latestSummary: QualityGateSummary | undefined;
    let latestEvaluatedAt = Number.NEGATIVE_INFINITY;
    let latestDirectoryModifiedAt = Number.NEGATIVE_INFINITY;

    for (const candidate of candidates) {
      const qualityDirectory = join(candidate.directory, "quality");
      const reportPath = join(qualityDirectory, "quality-gate-result.json");
      try {
        const qualityStat = lstatSync(qualityDirectory);
        const reportStat = lstatSync(reportPath);
        if (!qualityStat.isDirectory() || qualityStat.isSymbolicLink() ||
            !reportStat.isFile() || reportStat.isSymbolicLink() || reportStat.size > MAX_REPORT_BYTES) continue;
        const reportRealPath = realpathSync(reportPath);
        const runsRealPath = realpathSync(runsPath) + sep;
        if (!reportRealPath.startsWith(runsRealPath)) continue;
        const report = JSON.parse(readFileSync(reportPath, "utf8")) as Record<string, unknown>;
        const counts = report.counts as Record<string, unknown> | undefined;
        if (report.schemaVersion !== "1.0" || typeof report.passed !== "boolean" ||
            typeof report.evaluatedAt !== "string" || !Number.isFinite(Date.parse(report.evaluatedAt)) ||
            !isCount(report.diagnosticsCount) || !isCount(report.suppressedCount) ||
            !Array.isArray(report.blockingFindings) ||
            !counts || !isCount(counts.error) || !isCount(counts.warning) ||
            !isCount(counts.info) || !isCount(counts.hint)) continue;

        const evaluatedAt = Date.parse(report.evaluatedAt);
        let capabilities: QualityGateSummary["capabilities"] = [];
        let diagnosticDetails: QualityGateSummary["diagnosticDetails"] = { total: 0, truncated: false, items: [] };
        const diagnosticsPath = join(qualityDirectory, "diagnostics.json");
        try {
          const diagnosticsStat = lstatSync(diagnosticsPath);
          const diagnosticsRealPath = realpathSync(diagnosticsPath);
          if (diagnosticsStat.isFile() && !diagnosticsStat.isSymbolicLink() &&
              diagnosticsStat.size <= 5 * 1024 * 1024 && diagnosticsRealPath.startsWith(realpathSync(runsPath) + sep)) {
            const diagnostics = JSON.parse(readFileSync(diagnosticsPath, "utf8")) as unknown;
            if (Array.isArray(diagnostics) && diagnostics.length <= 10_000) {
              const groups = new Map<string, QualityGateSummary["capabilities"][number]>();
              const blockingIndexes = new Set<number>(report.blockingFindings
                .map((finding: unknown) => finding && typeof finding === "object" ? (finding as Record<string, unknown>).index : undefined)
                .filter((index: unknown): index is number => Number.isSafeInteger(index) && (index as number) >= 0 && (index as number) < diagnostics.length));
              const details: QualityGateSummary["diagnosticDetails"]["items"] = [];
              diagnostics.forEach((item, index) => {
                if (!item || typeof item !== "object") return;
                const diagnostic = item as Record<string, unknown>;
                const capability = diagnostic.capability;
                const severity = diagnostic.severity;
                if (typeof capability !== "string" || !/^[a-z][a-z-]{0,31}$/.test(capability) ||
                    !["error", "warning", "info", "hint"].includes(String(severity))) return;
                let group = groups.get(capability);
                if (!group) {
                  group = { capability, diagnosticsCount: 0, blockingCount: 0, suppressedCount: 0,
                    counts: { error: 0, warning: 0, info: 0, hint: 0 } };
                  groups.set(capability, group);
                }
                group.diagnosticsCount++;
                group.counts[severity as "error" | "warning" | "info" | "hint"]++;
                const suppression = diagnostic.suppression;
                const expiry = suppression && typeof suppression === "object" ? (suppression as Record<string, unknown>).expiresAt : undefined;
                const suppressed = typeof expiry === "string" && Number.isFinite(Date.parse(expiry)) && Date.parse(expiry) > evaluatedAt;
                const blocking = !suppressed && blockingIndexes.has(index);
                if (suppressed) group.suppressedCount++;
                else if (blocking) group.blockingCount++;
                if (details.length < 100) {
                  const file = diagnostic.file;
                  const safeFile = typeof file === "string" && file.length <= 1024 &&
                    !file.startsWith("/") && !file.includes("\\\\") && !/^[a-zA-Z]:/.test(file) &&
                    file.split("/").every(segment => segment.length > 0 && segment !== "." && segment !== ".." && !/[\\u0000-\\u001f\\u007f:]/.test(segment))
                    ? file : undefined;
                  const line = Number.isSafeInteger(diagnostic.line) && (diagnostic.line as number) > 0 ? diagnostic.line as number : undefined;
                  const column = Number.isSafeInteger(diagnostic.column) && (diagnostic.column as number) > 0 ? diagnostic.column as number : undefined;
                  details.push({
                    capability, severity: severity as "error" | "warning" | "info" | "hint",
                    ruleId: typeof diagnostic.ruleId === "string" ? diagnostic.ruleId.slice(0, 128) : "UNKNOWN",
                    message: typeof diagnostic.message === "string" ? diagnostic.message.slice(0, 2000) : "Diagnostic message unavailable",
                    ...(safeFile ? { file: safeFile } : {}), ...(line ? { line } : {}), ...(column ? { column } : {}),
                    ...(typeof diagnostic.tool === "string" ? { tool: diagnostic.tool.slice(0, 80) } : {}),
                    blocking, suppressed
                  });
                }
              });
              capabilities = [...groups.values()].sort((a, b) => a.capability.localeCompare(b.capability));
              diagnosticDetails = { total: diagnostics.length, truncated: diagnostics.length > details.length, items: details };
            }
          }
        } catch {
          // The aggregate gate result remains usable if its optional diagnostics artifact is unavailable.
        }
        if (evaluatedAt > latestEvaluatedAt ||
            (evaluatedAt === latestEvaluatedAt && candidate.modifiedAt > latestDirectoryModifiedAt)) {
          latestEvaluatedAt = evaluatedAt;
          latestDirectoryModifiedAt = candidate.modifiedAt;
          latestSummary = {
            status: report.passed ? "passed" : "blocked",
            evaluatedAt: report.evaluatedAt,
            diagnosticsCount: report.diagnosticsCount,
            blockingCount: report.blockingFindings.length,
            suppressedCount: report.suppressedCount,
            counts: { error: counts.error, warning: counts.warning, info: counts.info, hint: counts.hint },
            capabilities,
            diagnosticDetails
          };
        }
      } catch {
        continue;
      }
    }
    return latestSummary;
  } catch {
    return undefined;
  }
  return undefined;
}
