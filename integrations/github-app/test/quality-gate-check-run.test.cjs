const test = require("node:test");
const assert = require("node:assert/strict");
const modulePromise = import("../dist/quality-gate-check-run.js");

const diagnostic = (overrides = {}) => ({
  schemaVersion: "1.0",
  capability: "lint",
  ruleId: "RUFF_F401",
  severity: "error",
  message: "Unused import",
  file: "src/app.py",
  line: 12,
  column: 4,
  ...overrides
});

function gate(overrides = {}) {
  return {
    passed: false,
    evaluatedAt: "2026-12-06T12:00:00.000Z",
    counts: { error: 1, warning: 0, info: 0, hint: 0 },
    suppressedCount: 0,
    blockingFindings: [{ index: 0, ruleId: "RUFF_F401", severity: "error", message: "Unused import" }],
    invalidDiagnosticIndexes: [],
    issues: [],
    ...overrides
  };
}

test("formats a blocking source finding as a GitHub failure annotation", async () => {
  const { buildQualityGateCheckRunOutput } = await modulePromise;
  const output = buildQualityGateCheckRunOutput({ gate: gate(), diagnostics: [diagnostic()] });
  assert.equal(output.title, "Quality Gate bloqueado");
  assert.match(output.summary, /1 erros/);
  assert.deepEqual(output.annotations, [{
    path: "src/app.py",
    start_line: 12,
    end_line: 12,
    start_column: 4,
    end_column: 4,
    annotation_level: "failure",
    title: "RUFF_F401",
    message: "Unused import"
  }]);
});

test("maps warning and informational severities to GitHub annotation levels", async () => {
  const { buildQualityGateCheckRunOutput } = await modulePromise;
  const diagnostics = [
    diagnostic({ severity: "warning", line: 2 }),
    diagnostic({ severity: "info", line: 3 })
  ];
  const output = buildQualityGateCheckRunOutput({
    gate: gate({
      counts: { error: 0, warning: 1, info: 1, hint: 0 },
      blockingFindings: [
        { index: 0, ruleId: "STYLE_WARNING", severity: "warning", message: "warning" },
        { index: 1, ruleId: "STYLE_INFO", severity: "info", message: "info" }
      ]
    }),
    diagnostics
  });
  assert.deepEqual(output.annotations.map(item => item.annotation_level), ["warning", "notice"]);
});

test("omits unsafe paths and invalid source locations from annotations", async () => {
  const { buildQualityGateCheckRunOutput } = await modulePromise;
  const diagnostics = [
    diagnostic({ file: "../outside.py" }),
    diagnostic({ file: "C:/outside.py" }),
    diagnostic({ file: "src\\outside.py" }),
    diagnostic({ line: 0 }),
    diagnostic({ file: "src/valid.py", line: 1 })
  ];
  const output = buildQualityGateCheckRunOutput({
    gate: gate({
      counts: { error: 5, warning: 0, info: 0, hint: 0 },
      blockingFindings: diagnostics.map((_, index) => ({
        index, ruleId: "UNSAFE_PATH", severity: "error", message: "finding"
      }))
    }),
    diagnostics
  });
  assert.equal(output.annotations.length, 1);
  assert.equal(output.annotations[0].path, "src/valid.py");
  assert.match(output.summary, /4 achados bloqueantes não puderam ser vinculados com segurança/);
});

test("caps GitHub annotations at 50 and reports truncation in summary", async () => {
  const { buildQualityGateCheckRunOutput } = await modulePromise;
  const diagnostics = Array.from({ length: 60 }, (_, index) =>
    diagnostic({ line: index + 1 })
  );
  const output = buildQualityGateCheckRunOutput({
    gate: gate({
      counts: { error: 60, warning: 0, info: 0, hint: 0 },
      blockingFindings: diagnostics.map((_, index) => ({
        index, ruleId: "RUFF_F401", severity: "error", message: "Unused import"
      }))
    }),
    diagnostics
  });
  assert.equal(output.annotations.length, 50);
  assert.match(output.summary, /limitadas a 50 de 60/);
});

test("retains fail-closed gate metadata when diagnostics are invalid", async () => {
  const { buildQualityGateCheckRunOutput } = await modulePromise;
  const output = buildQualityGateCheckRunOutput({
    gate: gate({
      invalidDiagnosticIndexes: [0],
      issues: [{ code: "INVALID", path: "diagnostics[0]", message: "Invalid diagnostic" }]
    }),
    diagnostics: [null]
  });
  assert.equal(output.annotations, undefined);
  assert.match(output.summary, /Diagnósticos inválidos: 1/);
  assert.match(output.summary, /fail-closed/);
});

test("rejects malformed gate input", async () => {
  const { buildQualityGateCheckRunOutput } = await modulePromise;
  assert.throws(() => buildQualityGateCheckRunOutput({
    gate: gate({ passed: "yes" }),
    diagnostics: []
  }), /malformed/);
});

test("does not annotate a diagnostic that disagrees with the gate finding", async () => {
  const { buildQualityGateCheckRunOutput } = await modulePromise;
  const output = buildQualityGateCheckRunOutput({
    gate: gate(),
    diagnostics: [diagnostic({ severity: "warning" })]
  });
  assert.equal(output.annotations, undefined);
  assert.match(output.summary, /1 achados bloqueantes não puderam ser vinculados com segurança/);
});
