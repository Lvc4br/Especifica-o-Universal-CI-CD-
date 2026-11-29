const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const schema = JSON.parse(fs.readFileSync(path.join(__dirname, "../../../Schemas/ups.schema.json"), "utf8"));
const engineSource = fs.readFileSync(path.join(__dirname, "../../../Modules/Engine/Ups.ps1"), "utf8");

const allowedBlock = engineSource.match(/function Get-CicdUpsAllowedAdapters\s*\{\s*@\(([\s\S]*?)\)\s*\}/);

test("UPS Adapter Pipeline 1.0 schema and PowerShell engine share version and shape", () => {
  assert.equal(schema.properties.schemaVersion.const, "1.0");
  assert.equal(schema.properties.kind.const, "universal-pipeline");
  assert.deepEqual(schema.required, ["schemaVersion", "kind", "project", "steps"]);
  assert.equal(schema.properties.steps.minItems, 1);
  assert.equal(schema.properties.steps.maxItems, 500);
  assert.match(engineSource, /function Get-CicdUpsInspection/);
  assert.match(engineSource, /schemaVersion/);
});

test("UPS adapter enum matches the PowerShell runtime allowlist", () => {
  assert.ok(allowedBlock, "PowerShell adapter allowlist must remain discoverable");
  const runtimeIds = [...allowedBlock[1].matchAll(/"([^"]+)"/g)].map(match => match[1]).sort();
  const schemaIds = [...schema.properties.steps.items.properties.adapter.enum].sort();
  assert.deepEqual(runtimeIds, schemaIds);
});
