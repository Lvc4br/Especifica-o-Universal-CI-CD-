const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluateQualityGate } = require("../dist/quality-gate.js");

const policy = { schemaVersion: "1.0", blockOn: ["error"], failOnInvalidDiagnostics: true };
const diagnostic = (severity, extra = {}) => ({
  schemaVersion: "1.0",
  capability: "lint",
  ruleId: "LINT_SAMPLE_RULE",
  severity,
  message: "Example finding",
  ...extra
});

test("passes when no blocking diagnostics exist", () => {
  const result = evaluateQualityGate([diagnostic("warning")], policy, "2026-12-04T00:00:00.000Z");
  assert.equal(result.validPolicy, true);
  assert.equal(result.passed, true);
  assert.equal(result.counts.warning, 1);
});

test("blocks on configured severities and retains finding provenance", () => {
  const result = evaluateQualityGate([diagnostic("error", { file: "src/main.ts", line: 5 })], policy, "2026-12-04T00:00:00.000Z");
  assert.equal(result.passed, false);
  assert.deepEqual(result.blockingFindings.map(item => item.ruleId), ["LINT_SAMPLE_RULE"]);
});

test("honors only unexpired, reason-bearing suppressions", () => {
  const future = diagnostic("error", { suppression: { reason: "Tracked migration", expiresAt: "2027-01-01T00:00:00.000Z" } });
  const expired = diagnostic("error", { suppression: { reason: "Expired exception", expiresAt: "2026-01-01T00:00:00.000Z" } });
  const result = evaluateQualityGate([future, expired], policy, "2026-12-04T00:00:00.000Z");
  assert.equal(result.suppressedCount, 1);
  assert.equal(result.blockingFindings.length, 1);
  assert.equal(result.passed, false);
});

test("fails closed when any diagnostic is invalid", () => {
  const result = evaluateQualityGate([{ ...diagnostic("error"), unexpected: true }], policy, "2026-12-04T00:00:00.000Z");
  assert.equal(result.passed, false);
  assert.deepEqual(result.invalidDiagnosticIndexes, [0]);
});

test("rejects policies that weaken fail-closed behavior or contain duplicate severities", () => {
  const weak = evaluateQualityGate([], { ...policy, failOnInvalidDiagnostics: false }, "2026-12-04T00:00:00.000Z");
  assert.equal(weak.validPolicy, false);
  const duplicate = evaluateQualityGate([], { ...policy, blockOn: ["error", "error"] }, "2026-12-04T00:00:00.000Z");
  assert.equal(duplicate.validPolicy, false);
});

test("rejects malformed, impossible calendar dates and invalid time offsets", () => {
  for (const timestamp of [
    "not-a-date",
    "2026-02-30T12:00:00Z",
    "2026-13-01T12:00:00Z",
    "2026-12-01T25:00:00Z",
    "2026-12-01T12:00:00+25:00"
  ]) {
    assert.equal(evaluateQualityGate([], policy, timestamp).validPolicy, false, timestamp);
  }
  assert.equal(evaluateQualityGate([], policy, "2024-02-29T12:00:00Z").validPolicy, true);
});

test("rejects oversized diagnostic collections", () => {
  assert.equal(evaluateQualityGate(Array(10001).fill(diagnostic("info")), policy, "2026-12-04T00:00:00.000Z").validPolicy, false);
});
