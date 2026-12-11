const test = require("node:test");
const assert = require("node:assert/strict");
const modulePromise = import("../dist/quality-gate-artifact.js");

const sha = "a".repeat(40);
const leasedJob = {
  id: "owner/repo:7:" + sha,
  repository: "owner/repo",
  pullRequestNumber: 7,
  headSha: sha,
  state: "running",
  createdAt: "2026-12-06T12:00:00.000Z",
  updatedAt: "2026-12-06T12:01:00.000Z",
  leaseOwner: "worker-a",
  leaseExpiresAt: "2026-12-06T12:10:00.000Z",
  leaseGeneration: 4,
  attemptCount: 1
};
const diagnostic = {
  schemaVersion: "1.0",
  capability: "lint",
  ruleId: "RUFF_F401",
  severity: "error",
  message: "Unused import",
  file: "src/app.py",
  line: 12
};
function artifact(overrides = {}) {
  return {
    schemaVersion: "1.0",
    provenance: {
      jobId: leasedJob.id,
      repository: "owner/repo",
      pullRequestNumber: 7,
      headSha: sha,
      leaseOwner: "worker-a",
      leaseGeneration: 4,
      runId: "b".repeat(32),
      producedAt: "2026-12-06T12:02:00.000Z"
    },
    gate: {
      validPolicy: true,
      passed: false,
      evaluatedAt: "2026-12-06T12:02:00.000Z",
      counts: { error: 1, warning: 0, info: 0, hint: 0 },
      suppressedCount: 0,
      invalidDiagnosticIndexes: [],
      blockingFindings: [{
        index: 0, ruleId: "RUFF_F401", severity: "error", message: "Unused import"
      }],
      issues: []
    },
    diagnostics: [diagnostic],
    ...overrides
  };
}

test("accepts a Quality Gate artifact bound to the current job and lease", async () => {
  const { validateTrustedQualityGateArtifact } = await modulePromise;
  const result = validateTrustedQualityGateArtifact(artifact(), { job: leasedJob, terminalState: "failure" });
  assert.equal(result.valid, true, result.issues.join("; "));
  assert.deepEqual(result.issues, []);
});

test("rejects an artifact from a superseded lease generation", async () => {
  const { validateTrustedQualityGateArtifact } = await modulePromise;
  const value = artifact();
  value.provenance.leaseGeneration = 3;
  const result = validateTrustedQualityGateArtifact(value, { job: leasedJob, terminalState: "failure" });
  assert.equal(result.valid, false);
  assert.match(result.issues.join(" "), /lease generation is stale/);
});

test("rejects artifacts from another repository, PR or head SHA", async () => {
  const { validateTrustedQualityGateArtifact } = await modulePromise;
  for (const field of ["repository", "pullRequestNumber", "headSha"]) {
    const value = artifact();
    value.provenance[field] = field === "repository" ? "other/repo" :
      field === "pullRequestNumber" ? 8 : "c".repeat(40);
    const result = validateTrustedQualityGateArtifact(value, { job: leasedJob, terminalState: "failure" });
    assert.equal(result.valid, false, field);
  }
});

test("rejects a gate decision that disagrees with the durable job state", async () => {
  const { validateTrustedQualityGateArtifact } = await modulePromise;
  const result = validateTrustedQualityGateArtifact(artifact(), { job: leasedJob, terminalState: "success" });
  assert.equal(result.valid, false);
  assert.match(result.issues.join(" "), /does not match the durable terminal job state/);
});

test("rejects blocking findings that do not correlate to their diagnostic", async () => {
  const { validateTrustedQualityGateArtifact } = await modulePromise;
  const value = artifact();
  value.gate.blockingFindings[0].ruleId = "OTHER_RULE";
  const result = validateTrustedQualityGateArtifact(value, { job: leasedJob, terminalState: "failure" });
  assert.equal(result.valid, false);
  assert.match(result.issues.join(" "), /does not match its source diagnostic/);
});

test("rejects malformed, oversized and unbounded diagnostic collections", async () => {
  const { validateTrustedQualityGateArtifact } = await modulePromise;
  const malformed = validateTrustedQualityGateArtifact(null, { job: leasedJob, terminalState: "failure" });
  assert.equal(malformed.valid, false);
  const oversized = artifact({ diagnostics: Array.from({ length: 10001 }, () => diagnostic) });
  assert.equal(validateTrustedQualityGateArtifact(oversized, { job: leasedJob, terminalState: "failure" }).valid, false);
  const huge = artifact({ diagnostics: [diagnostic], extra: "x".repeat(5 * 1024 * 1024) });
  assert.equal(validateTrustedQualityGateArtifact(huge, { job: leasedJob, terminalState: "failure" }).valid, false);
});

test("rejects invalid indexes, duplicate findings and malformed timestamps", async () => {
  const { validateTrustedQualityGateArtifact } = await modulePromise;
  const value = artifact();
  value.gate.invalidDiagnosticIndexes = [2];
  value.gate.blockingFindings.push({ ...value.gate.blockingFindings[0] });
  value.provenance.producedAt = "not-a-date";
  const result = validateTrustedQualityGateArtifact(value, { job: leasedJob, terminalState: "failure" });
  assert.equal(result.valid, false);
  assert.match(result.issues.join(" "), /indexes are malformed/);
  assert.match(result.issues.join(" "), /duplicate blocking/);
  assert.match(result.issues.join(" "), /producedAt/);
});

test("rejects severity counts that do not cover all valid diagnostics", async () => {
  const { validateTrustedQualityGateArtifact } = await modulePromise;
  const value = artifact();
  value.gate.counts.error = 0;
  const result = validateTrustedQualityGateArtifact(value, { job: leasedJob, terminalState: "failure" });
  assert.equal(result.valid, false);
  assert.match(result.issues.join(" "), /severity counts do not match source diagnostics/);
});

test("rejects impossible calendar dates in artifact timestamps", async () => {
  const { validateTrustedQualityGateArtifact } = await modulePromise;
  const value = artifact();
  value.provenance.producedAt = "2026-02-30T12:00:00.000Z";
  const result = validateTrustedQualityGateArtifact(value, { job: leasedJob, terminalState: "failure" });
  assert.equal(result.valid, false);
  assert.match(result.issues.join(" "), /producedAt/);
});

test("rejects severity counts assigned to the wrong diagnostic severity", async () => {
  const { validateTrustedQualityGateArtifact } = await modulePromise;
  const value = artifact();
  value.gate.counts = { error: 0, warning: 1, info: 0, hint: 0 };
  const result = validateTrustedQualityGateArtifact(value, { job: leasedJob, terminalState: "failure" });
  assert.equal(result.valid, false);
  assert.match(result.issues.join(" "), /severity counts do not match source diagnostics/);
});

test("rejects invalid diagnostic indexes that do not match source validation", async () => {
  const { validateTrustedQualityGateArtifact } = await modulePromise;
  const value = artifact();
  value.diagnostics = [{ ...diagnostic, ruleId: "invalid rule" }];
  value.gate.counts = { error: 0, warning: 0, info: 0, hint: 0 };
  value.gate.invalidDiagnosticIndexes = [];
  value.gate.blockingFindings = [];
  value.gate.passed = false;
  const result = validateTrustedQualityGateArtifact(value, { job: leasedJob, terminalState: "failure" });
  assert.equal(result.valid, false);
  assert.match(result.issues.join(" "), /invalid diagnostic indexes do not match source diagnostics/);
});

test("rejects a single Windows path separator in normalized diagnostics", async () => {
  const { validateTrustedQualityGateArtifact } = await modulePromise;
  const value = artifact();
  value.diagnostics = [{ ...diagnostic, file: "src\\\\app.py" }];
  value.gate.counts = { error: 0, warning: 0, info: 0, hint: 0 };
  value.gate.invalidDiagnosticIndexes = [0];
  value.gate.blockingFindings = [];
  value.gate.passed = false;
  const result = validateTrustedQualityGateArtifact(value, { job: leasedJob, terminalState: "failure" });
  assert.equal(result.valid, true, result.issues.join("; "));
});
