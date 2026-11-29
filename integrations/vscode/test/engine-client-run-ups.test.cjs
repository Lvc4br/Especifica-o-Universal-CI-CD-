const test = require("node:test");
const assert = require("node:assert/strict");
const { buildEngineArgs } = require("../out/engineClient.js");

test("run-ups passes a selected pipeline path and explicit approval without shell interpolation", () => {
  const args = buildEngineArgs(
    "D:/engine/cicd.ps1",
    "run-ups",
    "D:/workspace",
    true,
    240,
    "D:/workspace/.cicd/pipeline.ups.json",
    "a".repeat(64)
  );
  assert.ok(args.includes("run-ups"));
  assert.ok(args.includes("-UpsPath"));
  assert.ok(args.includes("D:/workspace/.cicd/pipeline.ups.json"));
  assert.ok(args.includes("-TimeoutSeconds"));
  assert.ok(args.includes("240"));
  assert.ok(args.includes("-Approve"));
  assert.ok(args.includes("-ExpectedUpsSha256"));
  assert.ok(args.includes("a".repeat(64)));
  assert.equal(args.includes("&&"), false);
});
