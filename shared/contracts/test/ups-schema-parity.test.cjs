const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const schema = JSON.parse(fs.readFileSync(path.join(root, "Schemas/ups.schema.json"), "utf8"));
const catalog = JSON.parse(fs.readFileSync(path.join(root, "Schemas/adapter-catalog.json"), "utf8"));
const catalogSchema = JSON.parse(fs.readFileSync(path.join(root, "Schemas/adapter-catalog.schema.json"), "utf8"));
const engineSource = fs.readFileSync(path.join(root, "Modules/Engine/Ups.ps1"), "utf8");
const registrySource = fs.readFileSync(path.join(root, "Modules/Adapters/Registry.ps1"), "utf8");

test("UPS Adapter Pipeline 1.0 schema and PowerShell engine share version and shape", () => {
  assert.equal(schema.properties.schemaVersion.const, "1.0");
  assert.equal(schema.properties.kind.const, "universal-pipeline");
  assert.deepEqual(schema.required, ["schemaVersion", "kind", "project", "steps"]);
  assert.equal(schema.properties.steps.minItems, 1);
  assert.equal(schema.properties.steps.maxItems, 500);
  assert.match(engineSource, /function Get-CicdUpsInspection/);
  assert.match(engineSource, /schemaVersion/);
});

test("UPS schema adapter enum is an exact projection of the canonical catalog", () => {
  assert.equal(catalog.schemaVersion, "1.0");
  assert.equal(catalog.kind, "universal-adapter-catalog");
  const schemaIds = [...schema.properties.steps.items.properties.adapter.enum].sort();
  const catalogIds = catalog.adapters.map(adapter => adapter.id).sort();
  assert.deepEqual(catalogIds, schemaIds);
  assert.equal(new Set(catalogIds).size, catalogIds.length, "Catalog adapter IDs must be unique");
});

test("PowerShell UPS allowlist and runtime registry both resolve the canonical catalog", () => {
  assert.match(engineSource, /function Get-CicdUpsAllowedAdapters\s*\{[\s\S]*?Get-CicdAdapterCatalog/);
  assert.match(registrySource, /function Get-CicdAdapterCatalog/);
  assert.match(registrySource, /function Get-CicdAdapterDefinition/);
  assert.match(registrySource, /Get-CicdAdapterCatalog/);
  assert.match(registrySource, /adapter-catalog\.json/);
});

test("every catalog adapter has valid stable metadata and exactly one resolution strategy", () => {
  for (const adapter of catalog.adapters) {
    assert.match(adapter.id, /^[a-z][a-z0-9-]{1,63}$/);
    assert.ok(adapter.ecosystem);
    assert.ok(["quality", "test", "build", "security", "delivery"].includes(adapter.category));
    const hasStatic = typeof adapter.tool === "string" && Array.isArray(adapter.arguments);
    const hasVariants = Array.isArray(adapter.variants) && adapter.variants.length > 0;
    assert.notEqual(hasStatic, hasVariants, adapter.id + " must use either static metadata or variants");
    if (hasStatic) {
      assert.ok(adapter.tool.trim());
      assert.ok(adapter.arguments.every(argument => typeof argument === "string"));
    }
    if (hasVariants) {
      assert.ok(adapter.variants.every(variant =>
        typeof variant.tool === "string" &&
        Array.isArray(variant.arguments) &&
        variant.arguments.every(argument => typeof argument === "string") &&
        variant.when && typeof variant.when === "object"
      ));
      assert.equal(adapter.variants.filter(variant => variant.when.default === true).length, 1,
        adapter.id + " must define exactly one fallback variant");
    }
  }
});

test("Java Maven/Gradle selection is explicit and preserves both runtime variants", () => {
  for (const id of ["java-check", "java-tests", "java-build"]) {
    const adapter = catalog.adapters.find(item => item.id === id);
    assert.ok(adapter, id + " must exist");
    assert.equal(adapter.variants.length, 2);
    assert.equal(adapter.variants[0].when.fileExists, "pom.xml");
    assert.equal(adapter.variants[0].tool, "mvn");
    assert.equal(adapter.variants[1].when.default, true);
    assert.equal(adapter.variants[1].tool, "gradle");
  }
});

test("catalog JSON Schema declares strict versioned adapter metadata", () => {
  assert.equal(catalogSchema.properties.schemaVersion.const, "1.0");
  assert.equal(catalogSchema.properties.kind.const, "universal-adapter-catalog");
  assert.deepEqual(catalogSchema.required, ["schemaVersion", "kind", "adapters"]);
  assert.equal(catalogSchema.properties.adapters.maxItems, 500);
});
