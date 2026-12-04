const test = require("node:test");
const assert = require("node:assert/strict");
const { validateQualityDiagnostic } = require("../dist/quality-diagnostic.js");

const valid = {
  schemaVersion: "1.0",
  capability: "structure",
  ruleId: "STRUCTURE_REQUIRED_FILE",
  severity: "error",
  message: "Required file was not found.",
  file: "src/index.ts",
  line: 1,
  tool: "universal-quality-engine",
  helpUri: "https://example.com/rules/structure-required-file",
  suppression: { reason: "Legacy fixture", expiresAt: "2027-01-01T00:00:00.000Z" }
};

test("accepts a normalized quality diagnostic", () => {
  assert.deepEqual(validateQualityDiagnostic(valid), { valid: true, issues: [] });
});

test("accepts build as an explicit diagnostic capability", () => {
  assert.deepEqual(validateQualityDiagnostic({ ...valid, capability: "build" }), { valid: true, issues: [] });
});

test("rejects unknown fields and invalid capability, rule ID and severity", () => {
  const result = validateQualityDiagnostic({ ...valid, unexpected: true, capability: "deploy", ruleId: "bad-id", severity: "critical" });
  for (const code of ["QUALITY_DIAGNOSTIC_UNKNOWN_FIELD", "QUALITY_DIAGNOSTIC_CAPABILITY", "QUALITY_DIAGNOSTIC_RULE", "QUALITY_DIAGNOSTIC_SEVERITY"]) {
    assert.ok(result.issues.some(issue => issue.code === code), code);
  }
});

test("rejects absolute, traversal and Windows paths", () => {
  for (const file of ["/etc/passwd", "../outside.ts", "C:/secret.txt", "src\\..\\outside.ts", "src//file.ts"]) {
    assert.ok(validateQualityDiagnostic({ ...valid, file }).issues.some(issue => issue.code === "QUALITY_DIAGNOSTIC_FILE"), file);
  }
});

test("requires source file for line and column and bounds locations", () => {
  assert.ok(validateQualityDiagnostic({ ...valid, file: undefined, line: 2 }).issues.some(issue => issue.code === "QUALITY_DIAGNOSTIC_LOCATION_FILE"));
  assert.ok(validateQualityDiagnostic({ ...valid, line: 0 }).issues.some(issue => issue.code === "QUALITY_DIAGNOSTIC_LOCATION"));
});

test("requires HTTPS help links and auditable suppressions", () => {
  assert.ok(validateQualityDiagnostic({ ...valid, helpUri: "http://example.com" }).issues.some(issue => issue.code === "QUALITY_DIAGNOSTIC_HELP_URI"));
  assert.ok(validateQualityDiagnostic({ ...valid, suppression: { reason: "" } }).issues.some(issue => issue.code === "QUALITY_DIAGNOSTIC_SUPPRESSION"));
  assert.ok(validateQualityDiagnostic({ ...valid, suppression: { reason: "temporary", expiresAt: "not-a-date" } }).issues.some(issue => issue.code === "QUALITY_DIAGNOSTIC_SUPPRESSION_EXPIRY"));
});

test("rejects impossible calendar dates and invalid timezone offsets in suppressions", () => {
  for (const expiresAt of [
    "2026-02-30T12:00:00Z",
    "2026-13-01T12:00:00Z",
    "2026-12-01T25:00:00Z",
    "2026-12-01T12:00:00+25:00",
    "0000-01-01T00:00:00Z"
  ]) {
    assert.ok(
      validateQualityDiagnostic({ ...valid, suppression: { reason: "test", expiresAt } })
        .issues.some(issue => issue.code === "QUALITY_DIAGNOSTIC_SUPPRESSION_EXPIRY"),
      expiresAt
    );
  }
  assert.deepEqual(
    validateQualityDiagnostic({ ...valid, suppression: { reason: "test", expiresAt: "2024-02-29T12:00:00Z" } }),
    { valid: true, issues: [] }
  );
});

test("does not mutate the supplied diagnostic", () => {
  const input = structuredClone(valid);
  const before = JSON.stringify(input);
  validateQualityDiagnostic(input);
  assert.equal(JSON.stringify(input), before);
});
