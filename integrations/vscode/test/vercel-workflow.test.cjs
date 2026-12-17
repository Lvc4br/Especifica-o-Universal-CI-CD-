const test = require("node:test");
const assert = require("node:assert/strict");
const { createVercelStaticWorkflow } = require("../out/vercelWorkflow.js");

test("Vercel workflow uses required GitHub secrets and selected project directory", () => {
  const workflow = createVercelStaticWorkflow("main", "apps/site");
  assert.ok(workflow.includes("secrets.VERCEL_TOKEN"));
  assert.ok(workflow.includes("secrets.VERCEL_ORG_ID"));
  assert.ok(workflow.includes("secrets.VERCEL_PROJECT_ID"));
  assert.ok(workflow.includes("vercel-args: '--prod --yes'"));
  assert.ok(workflow.includes("working-directory: 'apps/site'"));
  assert.ok(workflow.includes("actions/checkout@v4"));
});

test("Vercel workflow deploys only production pushes on selected branch", () => {
  const workflow = createVercelStaticWorkflow("release", "site");
  assert.ok(workflow.includes("pull_request:"));
  assert.ok(workflow.includes("github.event_name != 'pull_request'"));
  assert.ok(workflow.includes("refs/heads/release"));
});

test("Vercel workflow sanitizes branch and project path", () => {
  const workflow = createVercelStaticWorkflow("main\\nmalicious: true", "../../outside");
  assert.ok(workflow.includes("refs/heads/main"));
  assert.ok(workflow.includes("working-directory: '.'"));
  assert.ok(!workflow.includes("malicious"));
  assert.ok(!workflow.includes("outside"));
});
