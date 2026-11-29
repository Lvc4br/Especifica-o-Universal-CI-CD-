const test = require("node:test");
const assert = require("node:assert/strict");
const { createProjectPassportSnapshot, validateProjectPassport } = require("../dist/project-passport.js");

const evidence = {
  schemaVersion: "1",
  generatedBy: "universal-cicd-workspace-analysis",
  mode: "read-only",
  technologies: [{
    id: "node",
    label: "Node.js",
    evidence: ["package.json"],
    confidence: "high",
    capabilities: { inspect: true, plan: true, execute: false },
    notes: ["Manifest detected."]
  }],
  ciSystems: ["GitHub Actions"],
  packageManager: "npm",
  scripts: [{ name: "test", command: "node --test --token=do-not-store" }],
  filesInspected: 2,
  warnings: []
};

const plan = {
  schemaVersion: 1,
  generatedBy: "universal-cicd-native-planner",
  mode: "declarative-only",
  technologyCount: 1,
  existingCi: ["GitHub Actions"],
  steps: [{
    id: "node-quality-review",
    title: "Review quality scripts",
    category: "quality",
    status: "review-required",
    rationale: "Review metadata before execution.",
    evidence: ["package.json"],
    requiredTools: ["Node.js"],
    executionEnabled: false,
    approvalRequired: true
  }],
  warnings: ["No commands were executed."]
};

const input = {
  projectName: "Example Project",
  workspaceFingerprint: "a".repeat(64),
  evidence,
  plan,
  now: "2026-11-29T16:00:00.000Z"
};

test("creates a valid privacy-minimized local passport", () => {
  const passport = createProjectPassportSnapshot(input);
  assert.equal(validateProjectPassport(passport).valid, true);
  assert.equal(passport.revision, 1);
  assert.equal(passport.technologies[0].id, "node");
  assert.deepEqual(passport.scriptNames, ["test"]);
  assert.equal(JSON.stringify(passport).includes("do-not-store"), false);
  assert.equal(JSON.stringify(passport).includes("node --test"), false);
});

test("increments revision and retains bounded history for the same workspace", () => {
  const first = createProjectPassportSnapshot(input);
  const second = createProjectPassportSnapshot({
    ...input,
    now: "2026-11-29T16:05:00.000Z",
    previous: first
  });
  assert.equal(second.revision, 2);
  assert.equal(second.createdAt, first.createdAt);
  assert.equal(second.events.length, 2);
  assert.equal(second.events[1].id, "revision-2");
});

test("starts a new passport when the workspace fingerprint changes", () => {
  const first = createProjectPassportSnapshot(input);
  const next = createProjectPassportSnapshot({
    ...input,
    workspaceFingerprint: "b".repeat(64),
    previous: first,
    now: "2026-11-29T16:05:00.000Z"
  });
  assert.equal(next.revision, 1);
  assert.notEqual(next.passportId, first.passportId);
});

test("rejects absolute paths, traversal and malformed fingerprints", () => {
  const passport = createProjectPassportSnapshot(input);
  for (const path of ["/private/file", "../outside/file", "C:/secret", "src\\..\\outside"]) {
    const candidate = {
      ...passport,
      technologies: [{ ...passport.technologies[0], evidence: [path] }]
    };
    assert.ok(validateProjectPassport(candidate).issues.some(issue => issue.code === "PROJECT_PASSPORT_EVIDENCE"));
  }
  assert.ok(validateProjectPassport({ ...passport, workspaceFingerprint: "not-a-hash" }).issues.some(issue => issue.code === "PROJECT_PASSPORT_FINGERPRINT"));
});

test("rejects unknown fields, invalid plan and event overflow", () => {
  const passport = createProjectPassportSnapshot(input);
  assert.ok(validateProjectPassport({ ...passport, absolutePath: "C:/private" }).issues.some(issue => issue.code === "PROJECT_PASSPORT_UNKNOWN_FIELD"));
  assert.ok(validateProjectPassport({ ...passport, currentPlan: { schemaVersion: 1, mode: "execute" } }).issues.some(issue => issue.code === "PROJECT_PASSPORT_PLAN"));
  assert.ok(validateProjectPassport({ ...passport, events: Array(51).fill(passport.events[0]) }).issues.some(issue => issue.code === "PROJECT_PASSPORT_EVENTS"));
});

test("does not mutate previous passport or input evidence", () => {
  const first = createProjectPassportSnapshot(input);
  const before = JSON.stringify(first);
  const evidenceBefore = JSON.stringify(evidence);
  createProjectPassportSnapshot({ ...input, previous: first, now: "2026-11-29T16:05:00.000Z" });
  assert.equal(JSON.stringify(first), before);
  assert.equal(JSON.stringify(evidence), evidenceBefore);
});
