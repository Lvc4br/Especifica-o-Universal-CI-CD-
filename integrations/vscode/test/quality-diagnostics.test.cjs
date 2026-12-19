const test = require("node:test");
const assert = require("node:assert/strict");
const { extractLintReportPath, parseLintReport } = require("../out/qualityDiagnostics");

const root = process.platform === "win32" ? "C:\\workspace\\project" : "/workspace/project";

test("normalizes diagnostics from report results", () => {
  const report = JSON.stringify({ results: [{ diagnostics: [{
    file: "src/app.ts", line: 8, column: 3, severity: "error",
    message: "Unexpected any", ruleId: "@typescript-eslint/no-explicit-any", tool: "eslint"
  }] }] });
  assert.deepEqual(parseLintReport(report, root), [{
    file: "src/app.ts", line: 8, column: 3, severity: "error",
    message: "Unexpected any", ruleId: "@typescript-eslint/no-explicit-any", tool: "eslint"
  }]);
});

test("rejects unsafe and absolute source paths", () => {
  const report = JSON.stringify({ results: [{ diagnostics: [
    { file: "../outside.ts", message: "outside" },
    { file: "/etc/passwd", message: "absolute" },
    { file: "src\\secret.ts", message: "backslash" },
    { file: "src/" + String.fromCharCode(1) + "bad.ts", message: "control" },
    { file: "src/safe.ts", message: "safe" }
  ] }] });
  assert.deepEqual(parseLintReport(report, root).map(item => item.file), ["src/safe.ts"]);
});

test("fails closed on malformed report and excessive size", () => {
  assert.throws(() => parseLintReport("{", root));
  assert.throws(() => parseLintReport(" ".repeat(5 * 1024 * 1024 + 1), root), /5 MiB/);
});

test("bounds diagnostic count", () => {
  const diagnostics = Array.from({ length: 10001 }, () => ({ file: "src/a.ts", message: "x" }));
  assert.throws(() => parseLintReport(JSON.stringify({ results: [{ diagnostics }] }), root), /10000/);
});

test("bounds source locations to the shared diagnostic contract", () => {
  const report = JSON.stringify({ results: [{ diagnostics: [
    { file: "src/max.ts", line: 10_000_000, column: 10_000_000, message: "upper bound" },
    { file: "src/too-large.ts", line: 10_000_001, column: 10_000_001, message: "out of range" },
    { file: "src/unsafe.ts", line: Number.MAX_SAFE_INTEGER + 1, column: -1, message: "unsafe values" },
    { file: "src/missing.ts", message: "missing location" }
  ] }] });
  const parsed = parseLintReport(report, root);
  assert.deepEqual(parsed.map(item => [item.line, item.column]), [
    [10_000_000, 10_000_000],
    [1, 1],
    [1, 1],
    [1, 1]
  ]);
});

test("extracts the report marker despite preceding and following output", () => {
  const stdout = "Universal CI/CD — Lint\nRelatório: .cicd/reports/run.json\n  [PASSED] Ruff\n";
  assert.equal(extractLintReportPath(stdout), ".cicd/reports/run.json");
});

test("does not mistake unrelated output for a report marker", () => {
  assert.equal(extractLintReportPath("Relatorio: missing accent\nReport: file.json\n"), undefined);
});
