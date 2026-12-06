const test = require("node:test");
const assert = require("node:assert/strict");
const { parseLintReport } = require("../out/qualityDiagnostics");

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
