const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "../src/workflowGraph.ts"), "utf8");

test("Workflow Graph webview enforces a restrictive CSP and has no remote resources", () => {
  assert.match(source, /default-src 'none'/);
  assert.match(source, /style-src 'nonce-/);
  assert.match(source, /script-src 'nonce-/);
  assert.match(source, /localResourceRoots: \[\]/);
  assert.doesNotMatch(source, /<script[^>]+src=|<link[^>]+href=/i);
});

test("Workflow Graph renders untrusted pipeline data through DOM text nodes", () => {
  assert.match(source, /textContent/);
  assert.match(source, /createElementNS/);
  assert.doesNotMatch(source, /innerHTML|outerHTML/);
  assert.match(source, /addEventListener\("keydown"/);
});

test("Workflow Graph distinguishes structural critical path and diagnostics", () => {
  assert.match(source, /criticalPathJobIds/);
  assert.match(source, /parallelGroups/);
  assert.match(source, /Recomendação:/);
  assert.match(source, /não duração/);
});

test("Workflow Graph message listener is disposed when its panel closes", () => {
  assert.match(source, /panel\.onDidDispose\(\(\) => messageListener\.dispose\(\)\)/);
});

test("Workflow Graph provides wave labels, job search and bounded zoom controls", () => {
  assert.match(source, /id="job-search"/);
  assert.match(source, /id="zoom-in"/);
  assert.match(source, /id="zoom-out"/);
  assert.match(source, /id="zoom-reset"/);
  assert.match(source, /Onda /);
  assert.match(source, /toLocaleLowerCase/);
  assert.match(source, /Math\.min\(2/);
  assert.match(source, /Math\.max\(0\.5/);
});
