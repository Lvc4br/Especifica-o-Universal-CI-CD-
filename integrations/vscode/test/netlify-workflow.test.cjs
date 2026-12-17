const test = require("node:test");
const assert = require("node:assert/strict");
const { createNetlifyWorkflow } = require("../out/netlifyWorkflow.js");

test("Netlify workflow references secrets and selected publish directory", () => {
  const workflow = createNetlifyWorkflow("main", "apps/web/dist");
  assert.ok(workflow.includes("secrets.NETLIFY_AUTH_TOKEN"));
  assert.ok(workflow.includes("secrets.NETLIFY_SITE_ID"));
  assert.ok(workflow.includes("publish-dir: 'apps/web/dist'"));
  assert.ok(workflow.includes("production-deploy: true"));
});

test("Netlify production deployment is limited to pushes on selected branch", () => {
  const workflow = createNetlifyWorkflow("release", "dist");
  assert.ok(workflow.includes("pull_request:"));
  assert.ok(workflow.includes("github.event_name != 'pull_request'"));
  assert.ok(workflow.includes("refs/heads/release"));
});

test("Netlify workflow sanitizes branch and publish path", () => {
  const workflow = createNetlifyWorkflow("main\\nmalicious: true", "../../outside");
  assert.ok(workflow.includes("refs/heads/main"));
  assert.ok(workflow.includes("publish-dir: 'dist'"));
  assert.ok(!workflow.includes("malicious"));
  assert.ok(!workflow.includes("outside"));
});
