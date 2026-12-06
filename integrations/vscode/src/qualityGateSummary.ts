import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";

export interface QualityGateSummary {
  status: "passed" | "blocked";
  evaluatedAt: string;
  diagnosticsCount: number;
  blockingCount: number;
  suppressedCount: number;
  counts: { error: number; warning: number; info: number; hint: number };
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
            counts: { error: counts.error, warning: counts.warning, info: counts.info, hint: counts.hint }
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
