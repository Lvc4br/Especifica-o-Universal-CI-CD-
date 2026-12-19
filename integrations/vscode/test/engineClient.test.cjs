const test = require("node:test");
const assert = require("node:assert/strict");
const { buildEngineArgs, takeOutputBudget } = require("../out/engineClient.js");

test("builds an argument vector without shell command concatenation", () => {
  const args = buildEngineArgs(
    "C:\\Universal CI-CD\\cicd.ps1",
    "status",
    "C:\\Users\\Developer\\My Project"
  );

  assert.deepEqual(args, [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-File",
    "C:\\Universal CI-CD\\cicd.ps1",
    "status",
    "-ProjectPath",
    "C:\\Users\\Developer\\My Project"
  ]);
});

test("does not approve a pipeline unless approval is explicitly passed", () => {
  const args = buildEngineArgs("/opt/engine/cicd.ps1", "run", "/workspace", false);
  assert.equal(args.includes("-Approve"), false);
});

test("adds the approval switch only for an approved run", () => {
  const args = buildEngineArgs("/opt/engine/cicd.ps1", "run", "/workspace", true);
  assert.equal(args.at(-1), "-Approve");
});

test("passes the configured timeout to the PowerShell engine", () => {
  const args = buildEngineArgs("/opt/engine/cicd.ps1", "run", "/workspace", false, 90);
  assert.deepEqual(args.slice(-2), ["-TimeoutSeconds", "90"]);
});

test("does not add approval to read-only commands", () => {
  const args = buildEngineArgs("/opt/engine/cicd.ps1", "plan", "/workspace", true);
  assert.equal(args.includes("-Approve"), false);
});


test("buildEngineArgs passes UPS path as a separate argument", () => {
  const args = buildEngineArgs(
    "C:/Universal CI-CD/cicd.ps1",
    "inspect-ups",
    "C:/workspace/project",
    false,
    600,
    "C:/workspace/project/.cicd/pipeline.ups.json"
  );
  assert.deepEqual(args.slice(-2), [
    "-UpsPath",
    "C:/workspace/project/.cicd/pipeline.ups.json"
  ]);
});

test("supports lint as an approval-gated quality command", () => {
  const preview = buildEngineArgs("/opt/engine/cicd.ps1", "lint", "/workspace", false);
  const approved = buildEngineArgs("/opt/engine/cicd.ps1", "lint", "/workspace", true);
  assert.equal(preview.includes("-Approve"), false);
  assert.equal(approved.at(-1), "-Approve");
});

test("keeps structure inspection read-only even if caller passes approval", () => {
  const args = buildEngineArgs("/opt/engine/cicd.ps1", "inspect-structure", "/workspace", true);
  assert.equal(args.includes("-Approve"), false);
});

test("output budget accepts only the remaining prefix", () => {
  assert.deepEqual(takeOutputBudget(4, "abcdef"), { accepted: "abcd", exceeded: true });
});

test("output budget allows exact fit without truncation", () => {
  assert.deepEqual(takeOutputBudget(4, "abcd"), { accepted: "abcd", exceeded: false });
});

test("output budget rejects all data after exhaustion", () => {
  assert.deepEqual(takeOutputBudget(0, "more"), { accepted: "", exceeded: true });
});

test("output budget preserves empty chunks", () => {
  assert.deepEqual(takeOutputBudget(4, ""), { accepted: "", exceeded: false });
});
