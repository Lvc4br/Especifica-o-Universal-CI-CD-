const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readCapabilityRunHistory } = require("../out/capabilityRunHistory");

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "universal-capability-history-"));
  const reports = path.join(root, ".cicd", "reports");
  fs.mkdirSync(reports, { recursive: true });
  return { root, reports };
}

function run(overrides = {}) {
  return {
    schemaVersion: "1.0",
    runId: "run-001",
    generatedAt: "2026-12-06T17:00:00.000Z",
    approved: true,
    performed: true,
    exitCode: 0,
    qualityGate: { status: "PASSED" },
    results: [
      { id: "lint-python", capability: "lint", status: "PASSED" },
      { id: "delivery-source-archive", capability: "delivery", status: "BLOCKED" },
      { id: "quality-gate", capability: "quality-gate", status: "PASSED" }
    ],
    ...overrides
  };
}

test("reads capability status from approved run reports", () => {
  const { root, reports } = fixture();
  try {
    fs.writeFileSync(path.join(reports, "one-run.json"), JSON.stringify(run()));
    const history = readCapabilityRunHistory(root);
    assert.equal(history.total, 1);
    assert.equal(history.runs[0].gateStatus, "PASSED");
    assert.deepEqual(history.runs[0].capabilities, [
      { capability: "delivery", status: "blocked", steps: 1 },
      { capability: "lint", status: "passed", steps: 1 },
      { capability: "quality-gate", status: "passed", steps: 1 }
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("rejects reports that were not approved or not performed", () => {
  const { root, reports } = fixture();
  try {
    fs.writeFileSync(path.join(reports, "unapproved-run.json"), JSON.stringify(run({ approved: false })));
    fs.writeFileSync(path.join(reports, "not-performed-run.json"), JSON.stringify(run({ performed: false })));
    const history = readCapabilityRunHistory(root);
    assert.equal(history.total, 0);
    assert.equal(history.runs.length, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("prioritizes failed states when multiple steps share a capability", () => {
  const { root, reports } = fixture();
  try {
    fs.writeFileSync(path.join(reports, "one-run.json"), JSON.stringify(run({
      results: [
        { capability: "lint", status: "PASSED" },
        { capability: "lint", status: "FAILED" },
        { capability: "test", status: "NOT_IMPLEMENTED" },
        { capability: "security", status: "SKIPPED" }
      ]
    })));
    const history = readCapabilityRunHistory(root);
    assert.deepEqual(history.runs[0].capabilities, [
      { capability: "lint", status: "failed", steps: 2 },
      { capability: "security", status: "skipped", steps: 1 },
      { capability: "test", status: "not-implemented", steps: 1 }
    ]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("orders reports newest first and limits visible history", () => {
  const { root, reports } = fixture();
  try {
    for (let i = 0; i < 35; i++) {
      fs.writeFileSync(path.join(reports, `${String(i).padStart(2, "0")}-run.json`), JSON.stringify(run({
        runId: "run-" + i,
        generatedAt: new Date(Date.UTC(2026, 11, 1, 0, i)).toISOString()
      })));
    }
    const history = readCapabilityRunHistory(root);
    assert.equal(history.total, 35);
    assert.equal(history.runs.length, 30);
    assert.equal(history.truncated, true);
    assert.equal(history.runs[0].runId, "run-34");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("ignores malformed, oversized and symlinked run reports", t => {
  const { root, reports } = fixture();
  const outside = path.join(root, "outside.json");
  fs.writeFileSync(outside, JSON.stringify(run()));
  try {
    fs.writeFileSync(path.join(reports, "bad-run.json"), "{");
    fs.writeFileSync(path.join(reports, "large-run.json"), "x".repeat(1024 * 1024 + 1));
    try { fs.symlinkSync(outside, path.join(reports, "linked-run.json")); } catch { t.skip("Symlinks unavailable"); return; }
    const history = readCapabilityRunHistory(root);
    assert.equal(history.total, 0);
    assert.equal(history.runs.length, 0);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
