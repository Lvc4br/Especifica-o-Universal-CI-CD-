const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../src/extension.ts"), "utf8");
const inspector = source.split("async function inspectUpsAdapterPipelineFile()")[1]?.split("async function inspectWorkflowGraphFile(")[0] ?? "";
const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"));

test("native UPS adapter inspector is bounded and uses the shared validator", () => {
  assert.ok(inspector.length > 0);
  assert.match(inspector, /showOpenDialog/);
  assert.match(inspector, /lstatSync/);
  assert.match(inspector, /info\.size > 1_000_000/);
  assert.match(inspector, /validateUpsAdapterPipeline\(document\)/);
  assert.match(inspector, /formatUpsAdapterPipelineInspection/);
});

test("native UPS adapter inspector never invokes PowerShell or a process executor", () => {
  assert.doesNotMatch(inspector, /runEngineCommand|executeCommand\(|spawn\(|execFile\(/);
  assert.ok(manifest.activationEvents.includes("onCommand:universalCicd.inspectAdapterUps"));
  assert.ok(manifest.contributes.commands.some(command => command.command === "universalCicd.inspectAdapterUps"));
});
