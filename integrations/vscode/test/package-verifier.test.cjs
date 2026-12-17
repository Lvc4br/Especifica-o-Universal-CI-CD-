const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const source = fs.readFileSync(require.resolve("../scripts/verify-vsix.cjs"), "utf8");

test("VSIX verifier checks ZIP integrity, required runtime files and manifest identity", () => {
  assert.match(source, /unzip.*-t/);
  assert.match(source, /extension\/package\.json/);
  assert.match(source, /extension\/out\/extension\.js/);
  assert.match(source, /@universal-cicd\/contracts\/dist\/index\.js/);
  assert.match(source, /universal-cicd-vscode/);
  assert.match(source, /0\.9\.2/);
});

test("workspace scripts build and stage shared contracts before test and packaging", () => {
  const manifest = JSON.parse(fs.readFileSync(require.resolve("../package.json"), "utf8"));
  assert.match(manifest.scripts.pretest, /@universal-cicd\/contracts/);
  assert.match(manifest.scripts.prepackage, /stage-contracts\.cjs/);
  assert.match(manifest.scripts.package, /universal-cicd-vscode-0\.9\.2\.vsix/);
  const stageScript = fs.readFileSync(require.resolve("../scripts/stage-contracts.cjs"), "utf8");
  assert.match(stageScript, /"shared",\s*"contracts"/);
  assert.match(stageScript, /contractDist/);
  assert.match(stageScript, /"out",\s*"node_modules",\s*"@universal-cicd",\s*"contracts"/);
});
