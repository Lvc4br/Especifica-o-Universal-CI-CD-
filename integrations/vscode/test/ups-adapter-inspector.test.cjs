const test = require("node:test");
const assert = require("node:assert/strict");
const { formatUpsAdapterPipelineInspection } = require("../out/upsAdapterInspector.js");

test("formats adapter pipeline metadata without implying execution", () => {
  const report = formatUpsAdapterPipelineInspection({
    schemaVersion: "1.0",
    kind: "universal-pipeline",
    project: { name: "python-quality" },
    steps: [
      { id: "python-lint", name: "Ruff lint", adapter: "python-lint" },
      { id: "python-tests", name: "Pytest", adapter: "python-tests", dependsOn: ["python-lint"], timeoutSeconds: 300 },
      { id: "optional-build", name: "Optional build", adapter: "python-build", enabled: false }
    ]
  });
  assert.match(report, /UPS ADAPTER PIPELINE 1.0/);
  assert.match(report, /Adaptador permitido: python-lint/);
  assert.match(report, /Depende de: python-lint/);
  assert.match(report, /\[DESABILITADA\] optional-build/);
  assert.match(report, /Nenhum adaptador, ferramenta, script ou processo foi iniciado/);
});
