const test = require("node:test");
const assert = require("node:assert/strict");
const { analyzeWorkspaceEntries } = require("../out/workspaceAnalysis.js");
const { validateWorkspaceEvidence } = require("@universal-cicd/contracts");

test("detects multiple languages and existing CI without running tools", () => {
  const result = analyzeWorkspaceEntries([
    { relativePath: "apps/web/package.json", content: JSON.stringify({ packageManager: "pnpm@9.0.0", scripts: { test: "vitest run", build: "vite build" } }) },
    { relativePath: "services/api/pyproject.toml" },
    { relativePath: "go.mod" },
    { relativePath: ".github/workflows/ci.yml" }
  ]);
  assert.deepEqual(result.technologies.map(item => item.id), ["node", "python", "go"]);
  assert.deepEqual(result.ciSystems, ["GitHub Actions"]);
  assert.equal(result.packageManager, "pnpm@9.0.0");
  assert.equal(result.scripts.length, 2);
  assert.ok(result.technologies.every(item => item.capabilities.execute === false));
  assert.equal(result.schemaVersion, "1");
  assert.equal(result.mode, "read-only");
  assert.equal(validateWorkspaceEvidence(result).valid, true);
});

test("does not infer support from unrelated files", () => {
  const result = analyzeWorkspaceEntries([{ relativePath: "README.md" }, { relativePath: "assets/logo.svg" }]);
  assert.equal(result.technologies.length, 0);
  assert.ok(result.warnings.length > 0);
  assert.equal(validateWorkspaceEvidence(result).valid, true);
});

test("handles malformed and oversized package manifests safely", () => {
  const malformed = analyzeWorkspaceEntries([{ relativePath: "package.json", content: "{" }]);
  assert.ok(malformed.warnings.some(item => item.includes("JSON inválido")));
  const oversized = analyzeWorkspaceEntries([{ relativePath: "package.json", content: " ".repeat(256001) }]);
  assert.ok(oversized.warnings.some(item => item.includes("256 KB")));
  assert.equal(oversized.scripts.length, 0);
});

test("detects dotnet projects and lockfile package managers", () => {
  const result = analyzeWorkspaceEntries([
    { relativePath: "src/App.csproj" },
    { relativePath: "pnpm-lock.yaml" },
    { relativePath: ".gitlab-ci.yml" }
  ]);
  assert.ok(result.technologies.some(item => item.id === "dotnet"));
  assert.equal(result.packageManager, "pnpm");
  assert.deepEqual(result.ciSystems, ["GitLab CI"]);
});
