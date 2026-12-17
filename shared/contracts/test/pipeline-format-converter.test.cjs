const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  convertWorkflowGraphToUps,
  convertUpsToWorkflowGraph
} = require("../dist/pipeline-format-converter.js");
const root = path.resolve(__dirname, "../../..");
const catalog = JSON.parse(fs.readFileSync(path.join(root, "Schemas/adapter-catalog.json"), "utf8"));

const graph = {
  version: "1",
  name: "python-quality",
  jobs: {
    quality: {
      steps: [
        { id: "lint", name: "Ruff", run: { executable: "ruff", args: ["check", "."] } },
        { id: "tests", name: "Pytest", run: { executable: "pytest", args: [] }, timeoutSeconds: 600 }
      ]
    },
    build: {
      needs: ["quality"],
      steps: [{ id: "package", name: "Build", run: { executable: "python", args: ["-m", "build"] } }]
    }
  }
};

const ups = {
  schemaVersion: "1.0",
  kind: "universal-pipeline",
  project: { name: "python-quality" },
  steps: [
    { id: "python-lint", name: "Ruff", adapter: "python-lint", workingDirectory: "." },
    { id: "python-tests", name: "Pytest", adapter: "python-tests", dependsOn: ["python-lint"], timeoutSeconds: 600 },
    { id: "python-build", name: "Build", adapter: "python-build", dependsOn: ["python-tests"] }
  ]
};

test("converts supported Workflow Graph commands into allowlisted UPS adapter declarations", () => {
  const result = convertWorkflowGraphToUps(graph, catalog);
  assert.equal(result.success, true);
  assert.equal(result.document.project.name, "python-quality");
  assert.deepEqual(result.document.steps.map(step => step.adapter), ["python-lint", "python-tests", "python-build"]);
  assert.deepEqual(result.document.steps[1].dependsOn, ["quality-lint"]);
  assert.equal(result.document.steps[1].timeoutSeconds, 600);
});

test("rejects unsupported diagnostic output formats in adapter metadata", () => {
  const invalidCatalog = structuredClone(catalog);
  invalidCatalog.adapters.find(adapter => adapter.id === "python-lint").diagnosticsFormat = "xml";
  const result = convertWorkflowGraphToUps({ version: "1", name: "Invalid format", jobs: {} }, invalidCatalog, []);
  assert.equal(result.success, false);
  assert.ok(result.issues.some(issue => issue.code === "CONVERSION_CATALOG_DIAGNOSTICS_FORMAT"));
});

test("rejects arbitrary executables and commands that do not exactly match the catalog", () => {
  const value = structuredClone(graph);
  value.jobs.quality.steps[0].run = { executable: "powershell", args: ["-Command", "Remove-Item"] };
  const result = convertWorkflowGraphToUps(value, catalog);
  assert.equal(result.success, false);
  assert.ok(result.issues.some(issue => issue.code === "CONVERSION_UNSUPPORTED_COMMAND"));
});

test("rejects Workflow Graph semantics that UPS 1.0 cannot represent", () => {
  const value = structuredClone(graph);
  value.jobs.quality.runsOn = ["linux"];
  value.jobs.quality.steps[0].run.env = { TOKEN: "secret" };
  const result = convertWorkflowGraphToUps(value, catalog);
  assert.equal(result.success, false);
  assert.ok(result.issues.some(issue => issue.code === "CONVERSION_RUNNER_UNSUPPORTED"));
  assert.ok(result.issues.some(issue => issue.code === "CONVERSION_ENV_UNSUPPORTED"));
});

test("converts UPS adapter declarations into metadata-only Workflow Graph jobs", () => {
  const result = convertUpsToWorkflowGraph(ups, catalog);
  assert.equal(result.success, true);
  assert.equal(result.document.version, "1");
  assert.equal(result.document.jobs["python-tests"].needs[0], "python-lint");
  assert.deepEqual(result.document.jobs["python-tests"].steps[0].run, { executable: "pytest", args: [] });
  assert.equal(result.document.jobs["python-tests"].steps[0].timeoutSeconds, 600);
});

test("rejects disabled UPS steps because Workflow Graph has no equivalent state", () => {
  const value = structuredClone(ups);
  value.steps[2].enabled = false;
  const result = convertUpsToWorkflowGraph(value, catalog);
  assert.equal(result.success, false);
  assert.ok(result.issues.some(issue => issue.code === "CONVERSION_DISABLED_STEP"));
});

test("resolves conditional Java adapters using supplied project file evidence", () => {
  const javaUps = {
    schemaVersion: "1.0",
    kind: "universal-pipeline",
    project: { name: "java-app" },
    steps: [{ id: "java-tests", name: "Java tests", adapter: "java-tests" }]
  };
  const maven = convertUpsToWorkflowGraph(javaUps, catalog, ["pom.xml"]);
  const gradle = convertUpsToWorkflowGraph(javaUps, catalog, ["build.gradle.kts"]);
  assert.equal(maven.success, true);
  assert.equal(maven.document.jobs["java-tests"].steps[0].run.executable, "mvn");
  assert.equal(gradle.success, true);
  assert.equal(gradle.document.jobs["java-tests"].steps[0].run.executable, "gradle");
  assert.ok(gradle.issues.some(issue => issue.code === "CONVERSION_ADAPTER_FALLBACK"));
});

test("rejects unsafe working directories and unknown UPS adapters", () => {
  const unsafe = structuredClone(ups);
  unsafe.steps[0].workingDirectory = "../outside";
  assert.equal(convertUpsToWorkflowGraph(unsafe, catalog).success, false);
  const unknown = structuredClone(ups);
  unknown.steps[0].adapter = "arbitrary-command";
  assert.equal(convertUpsToWorkflowGraph(unknown, catalog).success, false);
});

test("rejects a catalog with duplicate IDs or an unsupported version", () => {
  const duplicate = structuredClone(catalog);
  duplicate.adapters.push(duplicate.adapters[0]);
  assert.equal(convertUpsToWorkflowGraph(ups, duplicate).success, false);
  assert.equal(convertUpsToWorkflowGraph(ups, { ...catalog, schemaVersion: "2.0" }).success, false);
});

test("converts data only and never returns an execution authorization", () => {
  const result = convertWorkflowGraphToUps(graph, catalog);
  assert.equal(result.success, true);
  assert.equal("approved" in result.document, false);
  assert.equal("executionEnabled" in result.document, false);
});

test("rejects Workflow Graph documents that exceed the UPS step limit before mapping commands", () => {
  const value = { version: "1", name: "large", jobs: {} };
  for (let job = 0; job < 6; job++) {
    value.jobs["job" + job] = {
      steps: Array.from({ length: 100 }, (_, index) => ({
        id: "step" + index,
        run: { executable: "node", args: ["--version"] }
      }))
    };
  }
  const result = convertWorkflowGraphToUps(value, catalog);
  assert.equal(result.success, false);
  assert.ok(result.issues.some(issue => issue.code === "CONVERSION_STEP_LIMIT"));
});

test("bounds supplied project marker evidence", () => {
  const markers = Array(10001).fill("pom.xml");
  const result = convertUpsToWorkflowGraph(ups, catalog, markers);
  assert.equal(result.success, false);
  assert.ok(result.issues.some(issue => issue.code === "CONVERSION_PROJECT_EVIDENCE_LIMIT"));
});
