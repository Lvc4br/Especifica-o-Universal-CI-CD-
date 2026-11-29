const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createProjectPassport,
  refreshProjectPassport,
  validateProjectPassport
} = require("../dist/project-passport.js");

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
    notes: ["Manifesto detectado; nenhum script foi executado."]
  }],
  ciSystems: ["GitHub Actions"],
  packageManager: "npm",
  scripts: [{ name: "test", command: "node --test" }],
  filesInspected: 4,
  warnings: []
};

const input = {
  passportId: "passport_12345678-1234-1234-1234-123456789abc",
  snapshotId: "snapshot_12345678-1234-1234-1234-123456789abc",
  projectName: "sample-api",
  workspaceFolderName: "sample-api",
  capturedAt: "2026-11-29T16:30:00.000Z",
  evidence
};

function createdPassport() {
  const result = createProjectPassport(input);
  assert.equal(result.success, true);
  return result.passport;
}

test("creates a local metadata-only Project Passport", () => {
  const result = createProjectPassport(input);
  assert.equal(result.success, true);
  assert.equal(result.passport.schemaVersion, "1.0");
  assert.equal(result.passport.revision, 1);
  assert.equal(result.passport.assessment.status, "not-assessed");
  assert.equal(result.passport.currentSnapshot.evidence.technologies[0].id, "node");
  assert.deepEqual(result.passport.history, []);
  assert.equal(validateProjectPassport(result.passport).valid, true);
});

test("refreshes the current snapshot and stores a bounded historical summary", () => {
  const previous = createdPassport();
  const next = refreshProjectPassport(previous, {
    snapshotId: "snapshot_22345678-1234-1234-1234-123456789abc",
    capturedAt: "2026-11-30T16:30:00.000Z",
    evidence: { ...evidence, ciSystems: ["GitHub Actions", "Docker"] }
  });
  assert.equal(next.success, true);
  assert.equal(next.passport.revision, 2);
  assert.equal(next.passport.history.length, 1);
  assert.deepEqual(next.passport.history[0].technologyIds, ["node"]);
  assert.deepEqual(next.passport.currentSnapshot.evidence.ciSystems, ["GitHub Actions", "Docker"]);
  assert.equal(next.passport.assessment.status, "not-assessed");
});

test("rejects invalid workspace evidence and absolute evidence paths", () => {
  const invalid = { ...evidence, technologies: [{ ...evidence.technologies[0], evidence: ["/etc/passwd"] }] };
  const result = createProjectPassport({ ...input, evidence: invalid });
  assert.equal(result.success, false);
  assert.ok(result.issues.some(issue => issue.code === "WORKSPACE_EVIDENCE_PATHS"));
});

test("rejects duplicate snapshot IDs and timestamps that move backwards", () => {
  const passport = createdPassport();
  const duplicate = refreshProjectPassport(passport, {
    snapshotId: input.snapshotId,
    capturedAt: "2026-11-30T16:30:00.000Z",
    evidence
  });
  assert.equal(duplicate.success, false);
  assert.ok(duplicate.issues.some(issue => issue.code === "PROJECT_PASSPORT_DUPLICATE_SNAPSHOT"));
  const backwards = refreshProjectPassport(passport, {
    snapshotId: "snapshot_32345678-1234-1234-1234-123456789abc",
    capturedAt: "2026-11-28T16:30:00.000Z",
    evidence
  });
  assert.equal(backwards.success, false);
  assert.ok(backwards.issues.some(issue => issue.code === "PROJECT_PASSPORT_TIME_ORDER"));
});

test("caps history at 50 entries", () => {
  let passport = createdPassport();
  for (let index = 1; index <= 55; index++) {
    const hex = String(index).padStart(8, "0");
    const result = refreshProjectPassport(passport, {
      snapshotId: "snapshot_" + hex + "-1234-1234-1234-123456789abc",
      capturedAt: new Date(Date.parse(input.capturedAt) + index * 60_000).toISOString(),
      evidence
    });
    assert.equal(result.success, true);
    passport = result.passport;
  }
  assert.equal(passport.history.length, 50);
  assert.equal(validateProjectPassport(passport).valid, true);
});

test("rejects unknown fields and absolute workspace paths", () => {
  const passport = createdPassport();
  assert.equal(validateProjectPassport({ ...passport, absolutePath: "C:/private/project" }).valid, false);
  assert.equal(validateProjectPassport({
    ...passport,
    project: { ...passport.project, workspaceFolderName: "C:/private/project" }
  }).valid, false);
});

test("does not mutate the original passport or evidence", () => {
  const passport = createdPassport();
  const before = JSON.stringify(passport);
  const evidenceBefore = JSON.stringify(evidence);
  refreshProjectPassport(passport, {
    snapshotId: "snapshot_42345678-1234-1234-1234-123456789abc",
    capturedAt: "2026-11-30T16:30:00.000Z",
    evidence
  });
  assert.equal(JSON.stringify(passport), before);
  assert.equal(JSON.stringify(evidence), evidenceBefore);
});

test("rejects non-monotonic history and inconsistent revision counts", () => {
  const passport = createdPassport();
  const refreshed = refreshProjectPassport(passport, {
    snapshotId: "snapshot_52345678-1234-1234-1234-123456789abc",
    capturedAt: "2026-11-30T16:30:00.000Z",
    evidence
  }).passport;
  const reversed = {
    ...refreshed,
    history: [{
      ...refreshed.history[0],
      capturedAt: "2026-12-01T16:30:00.000Z"
    }]
  };
  assert.ok(validateProjectPassport(reversed).issues.some(issue => issue.code === "PROJECT_PASSPORT_HISTORY_ORDER"));
  assert.ok(validateProjectPassport({ ...refreshed, revision: 1 }).issues.some(issue => issue.code === "PROJECT_PASSPORT_REVISION_HISTORY"));
});
