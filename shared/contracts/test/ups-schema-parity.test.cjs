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

const registrySource = fs.readFileSync(path.join(__dirname, "../../../Modules/Adapters/Registry.ps1"), "utf8");
const registryDefinitions = [...registrySource.matchAll(/^\s*(?:"([^"]+)"|\$registry\["([^"]+)"\])\s*=\s*@\{\s*tool="([^"]+)";\s*arguments=@\(([^)]*)\)\s*\}/gm)];

test("every UPS schema adapter has a concrete PowerShell registry definition", () => {
  assert.ok(registryDefinitions.length > 0, "PowerShell adapter registry definitions must be discoverable");
  const schemaIds = new Set(schema.properties.steps.items.properties.adapter.enum);
  const registryIds = new Set(registryDefinitions.map(match => match[1] || match[2]));

  assert.deepEqual(
    [...schemaIds].filter(id => !registryIds.has(id)).sort(),
    [],
    "Every schema-approved adapter must resolve to a runtime registry definition"
  );
  assert.deepEqual(
    [...registryIds].filter(id => !schemaIds.has(id)).sort(),
    [],
    "The runtime registry must not expose adapters rejected by the UPS schema"
  );
});

test("each static PowerShell adapter definition has an executable tool and argument array", () => {
  for (const match of registryDefinitions) {
    const adapterId = match[1] || match[2];
    const tool = match[3];
    const rawArguments = match[4];
    assert.ok(adapterId, "Adapter ID must be present");
    assert.ok(tool.trim(), adapterId + " must declare a tool");
    assert.ok(rawArguments.trim() === "" || /^\s*(?:"[^"]*"\s*,?\s*)+$/.test(rawArguments),
      adapterId + " arguments must remain a literal string array");
  }
});
