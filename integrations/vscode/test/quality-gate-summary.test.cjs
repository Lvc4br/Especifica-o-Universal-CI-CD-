const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readLatestQualityGateSummary } = require("../out/qualityGateSummary");

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "universal-quality-gate-"));
  const run = path.join(root, ".cicd", "runs", "run-001", "quality");
  fs.mkdirSync(run, { recursive: true });
  return { root, report: path.join(run, "quality-gate-result.json") };
}

function report(overrides = {}) {
  return {
    schemaVersion: "1.0",
    evaluatedAt: "2026-12-06T17:00:00.000Z",
    passed: true,
    counts: { error: 0, warning: 2, info: 1, hint: 0 },
    suppressedCount: 0,
    diagnosticsCount: 3,
    invalidDiagnosticIndexes: [],
    blockingFindings: [],
    ...overrides
  };
}

test("reads the latest valid Quality Gate result", () => {
  const { root, report: reportPath } = fixture();
  try {
    fs.writeFileSync(reportPath, JSON.stringify(report()));
    assert.deepEqual(readLatestQualityGateSummary(root), {
      status: "passed",
      evaluatedAt: "2026-12-06T17:00:00.000Z",
      diagnosticsCount: 3,
      blockingCount: 0,
      suppressedCount: 0,
      counts: { error: 0, warning: 2, info: 1, hint: 0 }
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("reports blocked status and blocking findings", () => {
  const { root, report: reportPath } = fixture();
  try {
    fs.writeFileSync(reportPath, JSON.stringify(report({ passed: false, blockingFindings: [{ ruleId: "X" }] })));
    assert.equal(readLatestQualityGateSummary(root).status, "blocked");
    assert.equal(readLatestQualityGateSummary(root).blockingCount, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("ignores malformed and oversized reports", () => {
  const { root, report: reportPath } = fixture();
  try {
    fs.writeFileSync(reportPath, "{");
    assert.equal(readLatestQualityGateSummary(root), undefined);
    fs.writeFileSync(reportPath, "x".repeat(1024 * 1024 + 1));
    assert.equal(readLatestQualityGateSummary(root), undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("does not follow a symlinked report", t => {
  const { root, report: reportPath } = fixture();
  const outside = path.join(root, "outside.json");
  fs.writeFileSync(outside, JSON.stringify(report()));
  try {
    fs.writeFileSync(reportPath, JSON.stringify(report()));
    fs.unlinkSync(reportPath);
    try { fs.symlinkSync(outside, reportPath); } catch { t.skip("Symlinks unavailable"); return; }
    assert.equal(readLatestQualityGateSummary(root), undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
