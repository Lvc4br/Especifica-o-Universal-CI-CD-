const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { convertWorkflowGraphToUps } = require("../dist/pipeline-format-converter.js");

const root = path.resolve(__dirname, "../../..");
const catalogPath = path.join(root, "Schemas", "adapter-catalog.json");
const schemaPath = path.join(root, "Schemas", "adapter-catalog.schema.json");

test("canonical adapter catalog declares a version and action class for every adapter", () => {
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  assert.equal(catalog.adapters.length, 45);
  for (const adapter of catalog.adapters) {
    assert.match(adapter.version, /^[0-9]+\.[0-9]+\.[0-9]+$/);
    assert.deepEqual(adapter.actions, ["tool-execution"]);
    assert.ok(["lint", "code-analysis", "build", "test", "security", "delivery"].includes(adapter.capability));
  }
  const ruff = catalog.adapters.find(adapter => adapter.id === "python-lint");
  assert.equal(ruff.diagnosticsFormat, "ruff-json");
});

test("adapter catalog schema documents version and action metadata", () => {
  const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
  assert.ok(schema.$defs.adapter.properties.version);
  assert.ok(schema.$defs.adapter.properties.actions);
  assert.deepEqual(schema.$defs.adapter.properties.capability.enum, ["lint", "code-analysis", "build", "test", "security", "delivery"]);
  assert.deepEqual(schema.$defs.adapter.properties.diagnosticsFormat.enum, ["ruff-json", "rubocop-json", "stylelint-json"]);
  assert.deepEqual(schema.$defs.adapter.properties.actions.items.enum, [
    "read-only", "tool-execution", "workspace-write", "network-access",
    "secret-access", "publish", "deploy"
  ]);
});

test("rejects adapter capabilities that conflict with the catalog category", () => {
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  const invalidCatalog = structuredClone(catalog);
  invalidCatalog.adapters[0].capability = "test";
  const graph = { version: "1", name: "Invalid capability", jobs: {} };
  const result = convertWorkflowGraphToUps(graph, invalidCatalog, []);
  assert.equal(result.success, false);
  assert.ok(result.issues.some(issue => issue.code === "CONVERSION_CATALOG_CAPABILITY"));
});

test("canonical catalog remains valid for strict Workflow Graph conversion", () => {
  const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  const graph = {
    version: "1",
    name: "Catalog smoke",
    jobs: {
      quality: {
        steps: [{
          id: "lint",
          run: { executable: "ruff", args: ["check", "."] }
        }]
      }
    }
  };
  const result = convertWorkflowGraphToUps(graph, catalog, []);
  assert.equal(result.success, true, JSON.stringify(result.issues));
});
