import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";

export type CapabilityRunStatus = "passed" | "failed" | "blocked" | "skipped" | "not-implemented" | "unknown";

export interface CapabilityRunHistory {
  runs: Array<{
    runId: string;
    generatedAt: string;
    exitCode: number;
    gateStatus: "PASSED" | "BLOCKED" | "SKIPPED" | "UNKNOWN";
    capabilities: Array<{ capability: string; status: CapabilityRunStatus; steps: number }>;
  }>;
  total: number;
  truncated: boolean;
}

const MAX_REPORT_BYTES = 1024 * 1024;
const MAX_REPORTS = 10_000;
const MAX_VISIBLE_RUNS = 30;
const VALID_STATUSES: Record<string, CapabilityRunStatus> = {
  PASSED: "passed", FAILED: "failed", BLOCKED: "blocked",
  SKIPPED: "skipped", NOT_IMPLEMENTED: "not-implemented"
};

function safeCapability(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z][a-z-]{0,31}$/.test(value) ? value : undefined;
}

export function readCapabilityRunHistory(projectRoot: string): CapabilityRunHistory {
  try {
    const root = resolve(projectRoot);
    const cicd = join(root, ".cicd");
    const reports = join(cicd, "reports");
    const cicdStat = lstatSync(cicd);
    const reportsStat = lstatSync(reports);
    if (!cicdStat.isDirectory() || cicdStat.isSymbolicLink() ||
        !reportsStat.isDirectory() || reportsStat.isSymbolicLink()) {
      return { runs: [], total: 0, truncated: false };
    }
    const reportsReal = realpathSync(reports) + sep;
    const entries = readdirSync(reports, { withFileTypes: true })
      .filter(entry => entry.isFile() && !entry.isSymbolicLink() && entry.name.endsWith("-run.json"));
    if (entries.length > MAX_REPORTS) return { runs: [], total: entries.length, truncated: true };

    const parsed: CapabilityRunHistory["runs"] = [];
    for (const entry of entries) {
      const file = join(reports, entry.name);
      try {
        const stat = lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_REPORT_BYTES ||
            !realpathSync(file).startsWith(reportsReal)) continue;
        const report = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
        if (report.schemaVersion !== "1.0" || report.approved !== true || report.performed !== true ||
            typeof report.runId !== "string" || report.runId.length > 128 || typeof report.generatedAt !== "string" ||
            !Number.isFinite(Date.parse(report.generatedAt)) ||
            !Number.isSafeInteger(report.exitCode) || !Array.isArray(report.results) ||
            report.results.length > 10_000) continue;

        const groups = new Map<string, { status: CapabilityRunStatus; steps: number }>();
        for (const raw of report.results) {
          if (!raw || typeof raw !== "object") continue;
          const result = raw as Record<string, unknown>;
          const capability = safeCapability(result.capability);
          if (!capability) continue;
          const status = typeof result.status === "string" ? VALID_STATUSES[result.status] ?? "unknown" : "unknown";
          const existing = groups.get(capability);
          if (!existing) groups.set(capability, { status, steps: 1 });
          else {
            existing.steps++;
            // Preserve the most consequential state when multiple steps share a capability.
            const priority: CapabilityRunStatus[] = ["failed", "blocked", "not-implemented", "skipped", "unknown", "passed"];
            if (priority.indexOf(status) < priority.indexOf(existing.status)) existing.status = status;
          }
        }
        const gate = report.qualityGate && typeof report.qualityGate === "object"
          ? (report.qualityGate as Record<string, unknown>).status : undefined;
        parsed.push({
          runId: report.runId,
          generatedAt: report.generatedAt,
          exitCode: report.exitCode as number,
          gateStatus: gate === "PASSED" || gate === "BLOCKED" || gate === "SKIPPED" ? gate : "UNKNOWN",
          capabilities: [...groups.entries()].map(([capability, value]) => ({ capability, ...value }))
            .sort((a, b) => a.capability.localeCompare(b.capability))
        });
      } catch {
        // Ignore malformed individual reports without invalidating the rest of the bounded history.
      }
    }
    parsed.sort((a, b) => Date.parse(b.generatedAt) - Date.parse(a.generatedAt));
    return { runs: parsed.slice(0, MAX_VISIBLE_RUNS), total: parsed.length, truncated: parsed.length > MAX_VISIBLE_RUNS };
  } catch {
    return { runs: [], total: 0, truncated: false };
  }
}
