const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const nativeSource = fs.readFileSync(path.join(__dirname, "../src/nativePlanningCommand.ts"), "utf8");
const extensionSource = fs.readFileSync(path.join(__dirname, "../src/extension.ts"), "utf8");
const packageManifest = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"));

test("native analysis updates a versioned local workspace passport without writing project files", () => {
  assert.match(nativeSource, /createHash\("sha256"\)/);
  assert.match(nativeSource, /createProjectPassportSnapshot\(/);
  assert.match(nativeSource, /context\.workspaceState\.get/);
  assert.match(nativeSource, /context\.workspaceState\.update\(PASSPORT_STORAGE_KEY, passport\)/);
  assert.doesNotMatch(nativeSource, /writeFileSync|writeFile\(|fetch\(|https:\/\//);
});

test("passport viewer validates local data before displaying it", () => {
  assert.match(extensionSource, /function showProjectPassport\(/);
  assert.match(extensionSource, /validateProjectPassport\(stored\)/);
  assert.match(extensionSource, /universalCicd\.showProjectPassport/);
  assert.ok(packageManifest.activationEvents.includes("onCommand:universalCicd.showProjectPassport"));
  assert.ok(packageManifest.contributes.commands.some(command => command.command === "universalCicd.showProjectPassport"));
});

test("passport UI explains its local-only and privacy-minimized storage model", () => {
  assert.match(extensionSource, /workspaceState local do VS Code/);
  assert.match(extensionSource, /não contém caminhos absolutos/);
});
