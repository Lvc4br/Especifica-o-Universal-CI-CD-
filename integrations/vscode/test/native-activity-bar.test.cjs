const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

test("extension contributes a dedicated Universal CI/CD Activity Bar container", () => {
  const container = manifest.contributes.viewsContainers.activitybar.find(item => item.id === "universalCicd");
  assert.ok(container, "Activity Bar container must be contributed");
  assert.equal(container.title, "Universal CI/CD");
  assert.equal(container.icon, "./resources/universal-cicd.svg");
  assert.ok(fs.existsSync(path.join(root, container.icon)), "Activity Bar icon must exist");
});

test("Activity Bar opens a persistent guided overview webview", () => {
  const view = manifest.contributes.views.universalCicd.find(item => item.id === "universalCicd.overview");
  assert.ok(view, "guided overview must be contributed");
  assert.equal(view.type, "webview");
  assert.ok(manifest.activationEvents.includes("onView:universalCicd.overview"));
  const extensionSource = fs.readFileSync(path.join(root, "src", "extension.ts"), "utf8");
  assert.match(extensionSource, /registerWebviewViewProvider\("universalCicd\.overview"/);
  assert.match(extensionSource, /new DashboardWebviewViewProvider/);
  assert.doesNotMatch(extensionSource, /createTreeView\("universalCicd\.activityDashboard"/);
  assert.ok(!manifest.contributes.views.universalCicd.some(item => item.id === "universalCicd.activityDashboard"),
    "the Activity Bar should not duplicate the old command tree");
});

test("view title actions reference registered dashboard commands", () => {
  const menu = manifest.contributes.menus["view/title"];
  assert.ok(menu.some(item => item.command === "universalCicd.refreshDashboard"));
  assert.ok(menu.some(item => item.command === "universalCicd.showTutorial"));
  const commands = new Set(manifest.contributes.commands.map(item => item.command));
  for (const item of menu) assert.ok(commands.has(item.command), `missing command contribution: ${item.command}`);
});
