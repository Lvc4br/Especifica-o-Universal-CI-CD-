const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const manifest = require("../package.json");

test("sandbox execution command is explicit and disabled by default", () => {
  const command = "universalCicd.executeWorkflowInSandbox";
  assert.ok(manifest.activationEvents.includes("onCommand:" + command));
  assert.ok(manifest.contributes.commands.some(item => item.command === command));
  assert.equal(manifest.contributes.configuration.properties["universalCicd.execution.enabled"].default, false);
  assert.equal(manifest.contributes.configuration.properties["universalCicd.execution.enabled"].scope, "application");
  assert.equal(manifest.contributes.configuration.properties["universalCicd.execution.runtimeImage"].scope, "application");
  assert.equal(manifest.contributes.configuration.properties["universalCicd.execution.adapters"].scope, "application");
});
