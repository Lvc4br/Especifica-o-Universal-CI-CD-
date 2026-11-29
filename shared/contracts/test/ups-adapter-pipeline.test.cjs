const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { validateUpsAdapterPipeline } = require("../dist/ups-adapter-pipeline.js");

const root = path.resolve(__dirname, "../../..");
const example = JSON.parse(fs.readFileSync(path.join(root, "Docs/examples/ups-python.json"), "utf8"));
const workflowGraph = JSON.parse(fs.readFileSync(path.join(root, "Docs/examples/workflow-graph-python.json"), "utf8"));

test("accepts the official UPS Adapter Pipeline 1.0 example", () => {
  const result = validateUpsAdapterPipeline(example);
  assert.deepEqual(result, { valid: true, issues: [] });
});

test("rejects Universal Workflow Graph documents", () => {
  const result = validateUpsAdapterPipeline(workflowGraph);
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => issue.code === "UPS_ADAPTER_VERSION"));
  assert.ok(result.issues.some(issue => issue.code === "UPS_ADAPTER_KIND"));
});

test("rejects unknown adapters and unknown fields", () => {
  const result = validateUpsAdapterPipeline({
    ...example,
    extra: true,
    steps: [{ ...example.steps[0], adapter: "arbitrary-command" }]
  });
  assert.ok(result.issues.some(issue => issue.code === "UPS_ADAPTER_UNKNOWN_ADAPTER"));
  assert.ok(result.issues.some(issue => issue.code === "UPS_ADAPTER_UNKNOWN_FIELD"));
});

test("rejects duplicate IDs, missing dependencies and cycles", () => {
  const duplicate = validateUpsAdapterPipeline({
    ...example,
    steps: [
      { id: "same-id", name: "A", adapter: "python-lint" },
      { id: "same-id", name: "B", adapter: "python-tests" }
    ]
  });
  assert.ok(duplicate.issues.some(issue => issue.code === "UPS_ADAPTER_DUPLICATE_STEP"));

  const missing = validateUpsAdapterPipeline({
    ...example,
    steps: [{ id: "step-a", name: "A", adapter: "python-lint", dependsOn: ["missing-step"] }]
  });
  assert.ok(missing.issues.some(issue => issue.code === "UPS_ADAPTER_MISSING_DEPENDENCY"));

  const cycle = validateUpsAdapterPipeline({
    ...example,
    steps: [
      { id: "step-a", name: "A", adapter: "python-lint", dependsOn: ["step-b"] },
      { id: "step-b", name: "B", adapter: "python-tests", dependsOn: ["step-a"] }
    ]
  });
  assert.ok(cycle.issues.some(issue => issue.code === "UPS_ADAPTER_CYCLE"));
});

test("rejects unsafe working directories and invalid timeouts", () => {
  for (const workingDirectory of ["../outside", "/etc", "C:/private", "src/../../outside"]) {
    const result = validateUpsAdapterPipeline({
      ...example,
      steps: [{ ...example.steps[0], workingDirectory }]
    });
    assert.ok(result.issues.some(issue => issue.code === "UPS_ADAPTER_WORKING_DIRECTORY"), workingDirectory);
  }
  const timeout = validateUpsAdapterPipeline({
    ...example,
    steps: [{ ...example.steps[0], timeoutSeconds: 3601 }]
  });
  assert.ok(timeout.issues.some(issue => issue.code === "UPS_ADAPTER_TIMEOUT"));
});

test("rejects enabled steps depending on disabled steps", () => {
  const result = validateUpsAdapterPipeline({
    ...example,
    steps: [
      { id: "disabled-step", name: "Disabled", adapter: "python-lint", enabled: false },
      { id: "enabled-step", name: "Enabled", adapter: "python-tests", dependsOn: ["disabled-step"] }
    ]
  });
  assert.ok(result.issues.some(issue => issue.code === "UPS_ADAPTER_DISABLED_DEPENDENCY"));
});
