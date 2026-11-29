const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = path.resolve(__dirname, "../../..");
const catalog = JSON.parse(fs.readFileSync(path.join(root, "shared/contracts/adapters/adapter-catalog.v1.json"), "utf8"));
const schema = JSON.parse(fs.readFileSync(path.join(root, "Schemas/ups.schema.json"), "utf8"));
const upsEngine = fs.readFileSync(path.join(root, "Modules/Engine/Ups.ps1"), "utf8");
const registry = fs.readFileSync(path.join(root, "Modules/Adapters/Registry.ps1"), "utf8");

const catalogIds = catalog.adapters.map(adapter => adapter.id).sort();
const schemaIds = [...schema.properties.steps.items.properties.adapter.enum].sort();
const allowlistMatch = upsEngine.match(/function Get-CicdUpsAllowedAdapters\s*\{\s*@\(([\s\S]*?)\)\s*\}/);
const allowlistIds = allowlistMatch
  ? [...allowlistMatch[1].matchAll(/"([^"]+)"/g)].map(match => match[1]).sort()
  : [];
const staticRegistryIds = [...registry.matchAll(/"([^"]+)"\s*=\s*@\{\s*tool="/g)].map(match => match[1]);
const conditionalRegistryIds = [...registry.matchAll(/\$registry\["(java-[^"]+)"\]\s*=\s*@\{\s*tool="/g)].map(match => match[1]);
const registryIds = [...new Set([...staticRegistryIds, ...conditionalRegistryIds])].sort();

test("catalog adapter IDs match the UPS schema, PowerShell allowlist and runtime registry", () => {
  assert.ok(allowlistMatch, "PowerShell UPS allowlist must remain discoverable");
  assert.deepEqual(catalogIds, schemaIds);
  assert.deepEqual(catalogIds, allowlistIds);
  assert.deepEqual(catalogIds, registryIds);
});

test("catalog IDs and metadata are unique, complete and bounded", () => {
  assert.equal(catalog.schemaVersion, "1.0");
  assert.equal(catalog.catalogId, "universal-cicd-adapters");
  assert.equal(new Set(catalogIds).size, catalogIds.length);
  assert.equal(catalog.adapters.length, 45);
  for (const adapter of catalog.adapters) {
    assert.match(adapter.id, /^[a-z][a-z0-9-]+$/);
    assert.ok(adapter.ecosystem.length > 0);
    assert.ok(adapter.stage.length > 0);
    assert.ok(adapter.tool.length > 0);
    assert.equal(adapter.implementationStatus, "implemented");
    assert.equal(adapter.validationStatus, "not-universally-validated");
    assert.equal(adapter.approvalRequired, true);
    assert.ok(adapter.notes.length > 0);
  }
});

test("generated schema and PowerShell allowlist projections are synchronized", () => {
  const generator = path.join(root, "scripts/generate-adapter-projections.mjs");
  assert.doesNotThrow(() => execFileSync(process.execPath, [generator, "--check"], { cwd: root, stdio: "pipe" }));
});

test("catalog does not grant default execution permission", () => {
  assert.equal(catalog.executionPolicy.executionClass, "local-process");
  assert.equal(catalog.executionPolicy.approvalRequired, true);
  assert.equal(catalog.executionPolicy.defaultExecution, "disabled-until-approved");
});

test("catalog tool metadata matches runtime registry tool selection", () => {
  const staticTools = Object.fromEntries(
    [...registry.matchAll(/"([^"]+)"\\s*=\\s*@\\{\\s*tool="([^"]+)"/g)].map(match => [match[1], match[2]])
  );
  const javaTools = new Map();
  for (const match of registry.matchAll(/\\$registry\\["(java-[^"]+)"\\]\\s*=\\s*@\\{\\s*tool="([^"]+)"/g)) {
    const values = javaTools.get(match[1]) ?? new Set();
    values.add(match[2]);
    javaTools.set(match[1], values);
  }

  for (const adapter of catalog.adapters) {
    if (adapter.id.startsWith("java-")) {
      assert.equal(adapter.tool, "maven-or-gradle");
      assert.deepEqual([...javaTools.get(adapter.id)].sort(), ["gradle", "mvn"]);
    } else {
      assert.equal(adapter.tool, staticTools[adapter.id], adapter.id);
    }
  }
});
