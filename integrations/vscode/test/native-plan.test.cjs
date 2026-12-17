const test = require("node:test");
const assert = require("node:assert/strict");
const { analyzeWorkspaceEntries } = require("../out/workspaceAnalysis.js");
const { createNativeWorkspacePlan } = require("../out/nativePlan.js");
const { validateWorkspacePlan } = require("@universal-cicd/contracts");

test("creates review-only steps for mixed technologies", () => {
  const analysis = analyzeWorkspaceEntries([
    { relativePath: "apps/web/package.json", content: JSON.stringify({ scripts: { test: "vitest run" } }) },
    { relativePath: "services/api/pyproject.toml" },
    { relativePath: "go.mod" }
  ]);
  const plan = createNativeWorkspacePlan(analysis);
  assert.equal(plan.mode, "declarative-only");
  assert.equal(plan.technologyCount, 3);
  assert.ok(plan.steps.length >= 5);
  assert.ok(plan.steps.every(step => step.executionEnabled === false && step.approvalRequired === true));
  assert.ok(plan.steps.some(step => step.requiredTools.includes("Go toolchain")));
  assert.equal(validateWorkspacePlan(plan).valid, true);
});

test("preserves existing CI instead of recommending a replacement", () => {
  const analysis = analyzeWorkspaceEntries([
    { relativePath: "Cargo.toml" },
    { relativePath: ".github/workflows/ci.yml" }
  ]);
  const plan = createNativeWorkspacePlan(analysis);
  assert.deepEqual(plan.existingCi, ["GitHub Actions"]);
  assert.ok(plan.steps.some(step => step.id === "existing-ci-review"));
  assert.ok(!plan.steps.some(step => step.id === "ci-design-review"));
  assert.equal(validateWorkspacePlan(plan).valid, true);
});

test("returns a safe empty plan for an unknown workspace", () => {
  const analysis = analyzeWorkspaceEntries([{ relativePath: "README.md" }]);
  const plan = createNativeWorkspacePlan(analysis);
  assert.equal(plan.technologyCount, 0);
  assert.equal(plan.steps.length, 0);
  assert.ok(plan.warnings.length >= 2);
  assert.equal(validateWorkspacePlan(plan).valid, true);
});

test("does not expose package scripts as executable plan commands", () => {
  const analysis = analyzeWorkspaceEntries([
    { relativePath: "package.json", content: JSON.stringify({ scripts: { postinstall: "malicious-command" } }) }
  ]);
  const plan = createNativeWorkspacePlan(analysis);
  assert.ok(plan.steps.every(step => !("command" in step)));
  assert.ok(plan.steps.every(step => step.executionEnabled === false));
});
