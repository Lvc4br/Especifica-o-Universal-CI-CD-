const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../src/extension.ts"), "utf8");
const fn = source.split("async function runUpsWithApproval()")[1]?.split("async function executeWithApproval(")[0] ?? "";

test("UPS approval reviews the selected file, validates it and checks workspace boundaries", () => {
  assert.ok(fn.length > 0);
  assert.match(fn, /showOpenDialog/);
  assert.match(fn, /lstatSync/);
  assert.match(fn, /fileInfo\.size > 1_000_000/);
  assert.match(fn, /isSymbolicLink\(\)/);
  assert.match(fn, /realpathSync/);
  assert.match(fn, /relative\(workspaceRoot, approvedFilePath\)/);
  assert.match(fn, /validateUpsAdapterPipeline\(document\)/);
});

test("approval is modal and bound to the exact SHA-256 bytes of the reviewed file", () => {
  const modalIndex = fn.indexOf("showWarningMessage(");
  const executeIndex = fn.indexOf('execute("run-ups", true, approvedFilePath, approvedDigest)');
  assert.ok(modalIndex >= 0 && executeIndex > modalIndex);
  assert.match(fn, /createHash\("sha256"\)/);
  assert.match(fn, /currentDigest !== approvedDigest/);
  assert.match(fn, /Cancelar/);
  assert.match(fn, /O motor não é sandbox/);
});

test("execution command only receives approval after the confirmation branch", () => {
  assert.match(fn, /choice !== "Aprovar e executar"\) return/);
  assert.match(fn, /execute\("run-ups", true, approvedFilePath, approvedDigest\)/);
  assert.doesNotMatch(fn, /runEngineCommand\(/);
});
