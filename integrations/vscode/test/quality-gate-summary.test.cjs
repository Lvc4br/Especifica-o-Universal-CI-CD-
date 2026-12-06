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
      counts: { error: 0, warning: 2, info: 1, hint: 0 },
      capabilities: [],
      diagnosticDetails: { total: 0, truncated: false, items: [] }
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

test("finds the newest report even when more than the former 100-run window exists", () => {
  const { root } = fixture();
  try {
    const runs = path.join(root, ".cicd", "runs");
    const oldDirectory = path.join(runs, "run-001", "quality");
    fs.mkdirSync(oldDirectory, { recursive: true });
    fs.writeFileSync(path.join(oldDirectory, "quality-gate-result.json"), JSON.stringify(report({ evaluatedAt: "2026-12-01T00:00:00.000Z" })));
    const oldTime = new Date("2026-12-01T00:00:00.000Z");
    fs.utimesSync(path.dirname(oldDirectory), oldTime, oldTime);

    for (let index = 2; index <= 101; index++) {
      const directory = path.join(runs, `run-${String(index).padStart(3, "0")}`);
      fs.mkdirSync(directory, { recursive: true });
      const time = new Date(Date.UTC(2026, 11, 1, 0, index));
      fs.utimesSync(directory, time, time);
      if (index === 101) {
        const quality = path.join(directory, "quality");
        fs.mkdirSync(quality);
        fs.writeFileSync(path.join(quality, "quality-gate-result.json"), JSON.stringify(report({
          evaluatedAt: "2026-12-06T17:00:00.000Z",
          passed: false,
          blockingFindings: [{ ruleId: "LATEST" }]
        })));
      }
    }

    assert.equal(readLatestQualityGateSummary(root).status, "blocked");
    assert.equal(readLatestQualityGateSummary(root).blockingCount, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("uses evaluation time instead of directory modification order", () => {
  const { root } = fixture();
  try {
    const runs = path.join(root, ".cicd", "runs");
    const olderRun = path.join(runs, "run-older", "quality");
    const newerRun = path.join(runs, "run-newer", "quality");
    fs.mkdirSync(olderRun, { recursive: true });
    fs.mkdirSync(newerRun, { recursive: true });
    fs.writeFileSync(path.join(olderRun, "quality-gate-result.json"), JSON.stringify(report({
      evaluatedAt: "2026-12-05T10:00:00.000Z",
      passed: true
    })));
    fs.writeFileSync(path.join(newerRun, "quality-gate-result.json"), JSON.stringify(report({
      evaluatedAt: "2026-12-06T17:00:00.000Z",
      passed: false,
      blockingFindings: [{ ruleId: "LATEST_BY_TIME" }]
    })));

    const future = new Date("2026-12-07T00:00:00.000Z");
    const past = new Date("2026-12-04T00:00:00.000Z");
    fs.utimesSync(path.dirname(olderRun), future, future);
    fs.utimesSync(path.dirname(newerRun), past, past);

    const summary = readLatestQualityGateSummary(root);
    assert.equal(summary.status, "blocked");
    assert.equal(summary.evaluatedAt, "2026-12-06T17:00:00.000Z");
    assert.equal(summary.blockingCount, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("groups diagnostics by capability and maps blocking and active suppressions", () => {
  const { root, report: reportPath } = fixture();
  try {
    const qualityDirectory = path.dirname(reportPath);
    fs.writeFileSync(reportPath, JSON.stringify(report({
      blockingFindings: [{ index: 0, ruleId: "RUFF_E501" }],
      diagnosticsCount: 3,
      suppressedCount: 1
    })));
    fs.writeFileSync(path.join(qualityDirectory, "diagnostics.json"), JSON.stringify([
      { schemaVersion: "1.0", capability: "lint", severity: "error", ruleId: "RUFF_E501", message: "Line too long" },
      { schemaVersion: "1.0", capability: "lint", severity: "warning", ruleId: "RUFF_F401", message: "Unused import", suppression: { reason: "Accepted temporarily", expiresAt: "2026-12-07T00:00:00.000Z" } },
      { schemaVersion: "1.0", capability: "build", severity: "warning", ruleId: "BUILD_WARNING", message: "Build warning" }
    ]));
    const summary = readLatestQualityGateSummary(root);
    assert.deepEqual(summary.capabilities, [
      { capability: "build", diagnosticsCount: 1, blockingCount: 0, suppressedCount: 0, counts: { error: 0, warning: 1, info: 0, hint: 0 } },
      { capability: "lint", diagnosticsCount: 2, blockingCount: 1, suppressedCount: 1, counts: { error: 1, warning: 1, info: 0, hint: 0 } }
    ]);
    assert.deepEqual(summary.diagnosticDetails, {
      total: 3,
      truncated: false,
      items: [
        { capability: "lint", severity: "error", ruleId: "RUFF_E501", message: "Line too long", blocking: true, suppressed: false },
        { capability: "lint", severity: "warning", ruleId: "RUFF_F401", message: "Unused import", blocking: false, suppressed: true },
        { capability: "build", severity: "warning", ruleId: "BUILD_WARNING", message: "Build warning", blocking: false, suppressed: false }
      ]
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("ignores an unsafe or malformed diagnostics artifact without losing the aggregate gate result", () => {
  const { root, report: reportPath } = fixture();
  try {
    fs.writeFileSync(reportPath, JSON.stringify(report()));
    fs.writeFileSync(path.join(path.dirname(reportPath), "diagnostics.json"), "{");
    const summary = readLatestQualityGateSummary(root);
    assert.equal(summary.status, "passed");
    assert.deepEqual(summary.capabilities, []);
    assert.deepEqual(summary.diagnosticDetails, { total: 0, truncated: false, items: [] });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});


test("limits visible diagnostic details and rejects unsafe source paths", () => {
  const { root, report: reportPath } = fixture();
  try {
    const diagnostics = Array.from({ length: 125 }, (_, index) => ({
      schemaVersion: "1.0", capability: "lint", severity: "warning", ruleId: "RULE_" + index,
      message: "Finding " + index, file: index === 0 ? "../outside.txt" : index === 1 ? "src\\..\\outside.ts" : index === 2 ? "src/bad\u0000.ts" : "src/file-" + index + ".ts",
      line: index + 1, column: 2, tool: "test-tool"
    }));
    fs.writeFileSync(reportPath, JSON.stringify(report({ diagnosticsCount: diagnostics.length })));
    fs.writeFileSync(path.join(path.dirname(reportPath), "diagnostics.json"), JSON.stringify(diagnostics));
    const summary = readLatestQualityGateSummary(root);
    assert.equal(summary.diagnosticDetails.total, 125);
    assert.equal(summary.diagnosticDetails.items.length, 100);
    assert.equal(summary.diagnosticDetails.truncated, true);
    assert.equal(Object.hasOwn(summary.diagnosticDetails.items[0], "file"), false);
    assert.equal(Object.hasOwn(summary.diagnosticDetails.items[1], "file"), false);
    assert.equal(Object.hasOwn(summary.diagnosticDetails.items[2], "file"), false);
    assert.equal(summary.diagnosticDetails.items[3].file, "src/file-3.ts");
    assert.equal(summary.diagnosticDetails.items[3].line, 4);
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
