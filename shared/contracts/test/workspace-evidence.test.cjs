const test = require("node:test");
const assert = require("node:assert/strict");
const { validateWorkspaceEvidence } = require("../dist/workspace-evidence.js");

const validEvidence = {
  schemaVersion: "1",
  generatedBy: "universal-cicd-workspace-analysis",
  mode: "read-only",
  technologies: [{
    id: "node",
    label: "Node.js",
    evidence: ["package.json"],
    confidence: "high",
    capabilities: { inspect: true, plan: true, execute: false },
    notes: ["Manifesto detectado; comandos não executados."]
  }],
  ciSystems: ["GitHub Actions"],
  packageManager: "npm",
  scripts: [{ name: "test", command: "node --test" }],
  filesInspected: 3,
  warnings: []
};

test("accepts a valid read-only workspace evidence snapshot", () => {
  assert.deepEqual(validateWorkspaceEvidence(validEvidence), { valid: true, issues: [] });
});

test("rejects unsupported schema versions and unknown fields", () => {
  const result = validateWorkspaceEvidence({ ...validEvidence, schemaVersion: "2", unexpected: true });
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => issue.code === "WORKSPACE_EVIDENCE_VERSION"));
  assert.ok(result.issues.some(issue => issue.code === "WORKSPACE_EVIDENCE_UNKNOWN_FIELD"));
});

test("rejects absolute and traversal evidence paths", () => {
  for (const path of ["/etc/passwd", "../outside/package.json", "C:/secret.txt", "src\\..\\outside"]) {
    const result = validateWorkspaceEvidence({
      ...validEvidence,
      technologies: [{ ...validEvidence.technologies[0], evidence: [path] }]
    });
    assert.ok(result.issues.some(issue => issue.code === "WORKSPACE_EVIDENCE_PATHS"), path);
  }
});

test("rejects duplicate technology IDs and unsafe execution capability", () => {
  const technology = validEvidence.technologies[0];
  const result = validateWorkspaceEvidence({
    ...validEvidence,
    technologies: [technology, technology]
  });
  assert.ok(result.issues.some(issue => issue.code === "WORKSPACE_EVIDENCE_DUPLICATE_TECHNOLOGY"));
  const executable = validateWorkspaceEvidence({
    ...validEvidence,
    technologies: [{ ...technology, capabilities: { inspect: true, plan: true, execute: true } }]
  });
  assert.ok(executable.issues.some(issue => issue.code === "WORKSPACE_EVIDENCE_CAPABILITIES"));
});

test("rejects oversized or malformed metadata", () => {
  assert.ok(validateWorkspaceEvidence({ ...validEvidence, filesInspected: 10001 }).issues.some(issue => issue.code === "WORKSPACE_EVIDENCE_FILE_COUNT"));
  assert.ok(validateWorkspaceEvidence({ ...validEvidence, scripts: Array(31).fill(validEvidence.scripts[0]) }).issues.some(issue => issue.code === "WORKSPACE_EVIDENCE_SCRIPTS"));
  assert.ok(validateWorkspaceEvidence({ ...validEvidence, warnings: [""] }).issues.some(issue => issue.code === "WORKSPACE_EVIDENCE_WARNINGS"));
});

test("does not mutate the supplied snapshot", () => {
  const input = structuredClone(validEvidence);
  const before = JSON.stringify(input);
  validateWorkspaceEvidence(input);
  assert.equal(JSON.stringify(input), before);
});

test("allows an explicitly empty declared script command as manifest metadata", () => {
  const result = validateWorkspaceEvidence({
    ...validEvidence,
    scripts: [{ name: "placeholder", command: "" }]
  });
  assert.equal(result.valid, true);
});
