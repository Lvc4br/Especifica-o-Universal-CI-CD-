const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const extensionRoot = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, "package.json"), "utf8"));
const extensionSource = fs.readFileSync(path.join(extensionRoot, "src", "extension.ts"), "utf8");
const commandSource = fs.readFileSync(path.join(extensionRoot, "src", "trustedExecutionCommand.ts"), "utf8");

test("trusted local execution is globally opt-in and disabled by default", () => {
  const properties = manifest.contributes.configuration.properties;
  assert.deepEqual(properties["universalCicd.enableTrustedLocalExecution"], {
    type: "boolean", default: false, scope: "machine",
    description: properties["universalCicd.enableTrustedLocalExecution"].description
  });
  assert.deepEqual(properties["universalCicd.trustedAdapterIds"].default, []);
  assert.equal(properties["universalCicd.trustedAdapterIds"].scope, "machine");
  assert.deepEqual(properties["universalCicd.trustedExecutablePaths"].default, {});
  assert.equal(properties["universalCicd.trustedExecutablePaths"].scope, "machine");
  assert.deepEqual(properties["universalCicd.trustedEnvironmentKeys"].default, []);
  assert.equal(properties["universalCicd.trustedEnvironmentKeys"].scope, "machine");
});

test("trusted execution command is contributed, activated and registered by the Extension Host", () => {
  assert.ok(manifest.activationEvents.includes("onCommand:universalCicd.executeTrustedStep"));
  assert.ok(manifest.contributes.commands.some(command => command.command === "universalCicd.executeTrustedStep"));
  assert.match(extensionSource, /registerTrustedExecutionCommand\(context, output\)/);
  assert.match(commandSource, /registerCommand\("universalCicd\.executeTrustedStep"/);
});

test("trust settings are read from global values, never merged workspace settings", () => {
  assert.match(commandSource, /configuration\.inspect<T>\(key\)\?\.globalValue/);
  assert.match(commandSource, /getGlobal<boolean>\(configuration, "enableTrustedLocalExecution"\)/);
  assert.match(commandSource, /getGlobal<unknown>\(configuration, "trustedAdapterIds"\)/);
  assert.match(commandSource, /getGlobal<unknown>\(configuration, "trustedExecutablePaths"\)/);
  assert.match(commandSource, /getGlobal<unknown>\(configuration, "trustedEnvironmentKeys"\)/);
  assert.doesNotMatch(commandSource, /configuration\.get<.*trusted(AdapterIds|ExecutablePaths|LocalExecution)/);
});

test("command requires a workspace-contained graph and exact catalog resolution", () => {
  assert.match(commandSource, /readWorkspaceGraph/);
  assert.match(commandSource, /isWithin\(workspaceRoot, graphPath\)/);
  assert.match(commandSource, /validateWorkflowGraph\(graph\)/);
  assert.match(commandSource, /catalog\.resolveAdapter\(step, root\)/);
  assert.match(commandSource, /showQuickPick/);
  assert.match(commandSource, /Aprovar uma vez/);
});

test("command passes only allowlisted host environment variables", () => {
  assert.match(commandSource, /for \\(const key of keys\\)/);
  assert.match(commandSource, /process\\.env\\[key\\]/);
  assert.match(commandSource, /isForbiddenExecutionEnvironmentKey\\(key\\)/);
  assert.doesNotMatch(commandSource, /env:\\s*process\\.env/);
});
