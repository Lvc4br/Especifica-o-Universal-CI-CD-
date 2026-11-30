const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const legacySchemaPath = path.join(root, "Schemas", "adapter-catalog.schema.json");
const nextSchemaPath = path.join(root, "Schemas", "adapter-catalog-v1.1.schema.json");
const catalogPath = path.join(root, "Schemas", "adapter-catalog.json");

test("adapter catalog 1.1 is a separate schema and requires explicit bounded inputs", () => {
  const legacy = JSON.parse(fs.readFileSync(legacySchemaPath, "utf8"));
  const next = JSON.parse(fs.readFileSync(nextSchemaPath, "utf8"));
  assert.equal(legacy.properties.schemaVersion.const, "1.0");
  assert.equal(next.properties.schemaVersion.const, "1.1");
  assert.ok(next.$defs.adapter.required.includes("inputs"));
  const inputs = next.$defs.adapter.properties.inputs;
  assert.deepEqual(inputs.required, [
    "include", "maxFiles", "maxFileBytes", "maxTotalBytes", "fileTypes"
  ]);
  assert.equal(inputs.properties.include.minItems, 1);
  assert.equal(inputs.properties.include.maxItems, 32);
  assert.equal(inputs.properties.maxFiles.maximum, 10000);
  assert.equal(inputs.properties.maxFileBytes.maximum, 104857600);
  assert.equal(inputs.properties.maxTotalBytes.maximum, 1073741824);
  assert.equal(inputs.properties.fileTypes.const, "utf8-text");
});

test("catalog 1.0 remains unchanged and is not silently upgraded to snapshot execution", () => {
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  assert.equal(catalog.schemaVersion, "1.0");
  assert.equal(catalog.adapters.length, 45);
  assert.ok(catalog.adapters.every(adapter => adapter.inputs === undefined));
});

test("input patterns reject absolute paths, traversal, and backslash path syntax at schema level", () => {
  const pattern = new RegExp(JSON.parse(fs.readFileSync(nextSchemaPath, "utf8")).$defs.inputPattern.pattern);
  for (const invalid of ["/etc/passwd", "../.env", "src/../../secret", "C:\\Users\\x", "src\\file.ts"]) {
    assert.equal(pattern.test(invalid), false, invalid);
  }
  for (const valid of ["package.json", "src/**/*.ts", "config/*.json"]) {
    assert.equal(pattern.test(valid), true, valid);
  }
});
