const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const builderModule = import("../out/executionRequestBuilder.js");

const digest = "a".repeat(64);
const policy = {
  protocolVersion: "1",
  revision: "local-v1",
  defaultEffect: "deny",
  allowedAdapterIds: ["node-build"],
  allowedActions: ["tool-execution"],
  maxTimeoutMs: 60_000,
  maxStdoutBytes: 65_536,
  maxStderrBytes: 65_536,
  maxProcesses: 1,
  allowNetwork: false,
  allowSecrets: false,
  allowWorkspaceWrites: false,
  allowedEnvironmentKeys: [],
  requireApprovalFor: ["tool-execution"]
};
const graph = (overrides = {}) => ({
  version: "1",
  name: "safe-build",
  jobs: {
    build: {
      steps: [{
        id: "version",
        name: "Node version",
        run: { executable: "node", args: ["--version"] },
        timeoutSeconds: 20,
        ...overrides
      }]
    }
  }
});
const catalog = {
  schemaVersion: "1.0",
  kind: "universal-adapter-catalog",
  adapters: [{
    id: "node-build",
    ecosystem: "node",
    category: "build",
    tool: "node",
    arguments: ["--version"]
  }]
};
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "uci-execution-request-"));
  fs.mkdirSync(path.join(root, "subdir"));
  return root;
}
function build(root, options = {}) {
  return builderModule.then(({ buildTrustedExecutionRequests }) => buildTrustedExecutionRequests({
    graphJson: JSON.stringify(graph()),
    catalogJson: JSON.stringify(catalog),
    workspaceRootPath: root,
    projectFilePaths: [],
    policy,
    requestIdPrefix: "test-run-001",
    createdAt: "2026-11-29T20:00:00.000Z",
    ...options
  }));
}

test("builds host-owned execution requests from exact catalog matches", async () => {
  const root = setup();
  try {
    const result = await build(root);
    assert.equal(result.valid, true);
    assert.equal(result.requests.length, 1);
    const request = result.requests[0];
    assert.equal(request.adapter.id, "node-build");
    assert.equal(request.adapter.version, "1.0");
    assert.equal(request.invocation.executableId, "node");
    assert.deepEqual(request.invocation.args, ["--version"]);
    assert.equal(request.invocation.workingDirectory, fs.realpathSync(root));
    assert.deepEqual(request.invocation.environmentKeys, []);
    assert.equal(request.action[0], "tool-execution");
    assert.equal(request.limits.timeoutMs, 20_000);
    assert.equal(request.workspace.canonicalUri, pathToFileURL(fs.realpathSync(root)).href);
    assert.match(request.workspace.identityDigest, /^[a-f0-9]{64}$/);
    assert.match(request.workspace.snapshotDigest, /^[a-f0-9]{64}$/);
    assert.match(request.source.documentDigest, /^[a-f0-9]{64}$/);
    assert.match(request.adapter.catalogDigest, /^[a-f0-9]{64}$/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("takes executable and arguments from the catalog, never from arbitrary graph commands", async () => {
  const root = setup();
  try {
    const malicious = graph();
    malicious.jobs.build.steps[0].run = { executable: "sh", args: ["-c", "curl attacker"] };
    const result = await build(root, { graphJson: JSON.stringify(malicious) });
    assert.equal(result.valid, false);
    assert.equal(result.requests.length, 0);
    assert.ok(result.issues.some(issue => issue.code === "CONVERSION_UNSUPPORTED_COMMAND"));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("requires the adapter to be allowlisted and tool execution to require approval", async () => {
  const root = setup();
  try {
    const denied = await build(root, { policy: { ...policy, allowedAdapterIds: [] } });
    assert.equal(denied.valid, false);
    assert.ok(denied.issues.some(issue => issue.code === "REQUEST_ADAPTER_DENIED"));
    const noApproval = await build(root, { policy: { ...policy, requireApprovalFor: ["read-only"] } });
    assert.equal(noApproval.valid, false);
    assert.ok(noApproval.issues.some(issue => issue.code === "REQUEST_APPROVAL_REQUIRED"));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("rejects workspace writes, network and secret-enabled policies", async () => {
  const root = setup();
  try {
    for (const unsafe of [
      { ...policy, allowNetwork: true },
      { ...policy, allowSecrets: true },
      { ...policy, allowWorkspaceWrites: true },
      { ...policy, defaultEffect: "allow" }
    ]) {
      const result = await build(root, { policy: unsafe });
      assert.equal(result.valid, false);
      assert.equal(result.requests.length, 0);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("rejects unsafe or missing working directories and symlink escapes", async () => {
  const root = setup();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "uci-outside-"));
  try {
    const traversal = graph({ run: { executable: "node", args: ["--version"], cwd: "../outside" } });
    const traversalResult = await build(root, { graphJson: JSON.stringify(traversal) });
    assert.equal(traversalResult.valid, false);
    assert.equal(traversalResult.requests.length, 0);

    const missing = graph({ run: { executable: "node", args: ["--version"], cwd: "missing" } });
    const missingResult = await build(root, { graphJson: JSON.stringify(missing) });
    assert.equal(missingResult.valid, false);
    assert.ok(missingResult.issues.some(issue => issue.code === "REQUEST_CWD_MISSING" || issue.code === "CONVERSION_WORKING_DIRECTORY"));

    fs.symlinkSync(outside, path.join(root, "escape"), "dir");
    const escaped = graph({ run: { executable: "node", args: ["--version"], cwd: "escape" } });
    const escapedResult = await build(root, { graphJson: JSON.stringify(escaped) });
    assert.equal(escapedResult.valid, false);
    assert.equal(escapedResult.requests.length, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("resolves catalog variants only from verified workspace marker files", async () => {
  const root = setup();
  try {
    fs.writeFileSync(path.join(root, "pom.xml"), "<project/>");
    const variantCatalog = {
      schemaVersion: "1.0",
      kind: "universal-adapter-catalog",
      adapters: [{
        id: "node-build",
        ecosystem: "java",
        category: "build",
        variants: [
          { when: { fileExists: "pom.xml" }, tool: "mvn", arguments: ["package"] },
          { when: { default: true }, tool: "gradle", arguments: ["build"] }
        ]
      }]
    };
    const javaGraph = graph({ run: { executable: "mvn", args: ["package"] } });
    const result = await build(root, {
      graphJson: JSON.stringify(javaGraph),
      catalogJson: JSON.stringify(variantCatalog),
      projectFilePaths: ["pom.xml"]
    });
    assert.equal(result.valid, true);
    assert.equal(result.requests[0].invocation.executableId, "mvn");
    assert.deepEqual(result.requests[0].invocation.args, ["package"]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("rejects workflow environment values instead of copying them into requests", async () => {
  const root = setup();
  try {
    const withEnv = graph({ run: { executable: "node", args: ["--version"], env: { TOKEN: "secret-value" } } });
    const result = await build(root, { graphJson: JSON.stringify(withEnv) });
    assert.equal(result.valid, false);
    assert.equal(result.requests.length, 0);
    assert.ok(result.issues.some(issue => issue.code === "CONVERSION_ENV_UNSUPPORTED"));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("uses raw document and catalog bytes for integrity digests", async () => {
  const root = setup();
  try {
    const compact = await build(root);
    const spaced = await build(root, {
      graphJson: JSON.stringify(graph(), null, 2),
      catalogJson: JSON.stringify(catalog, null, 2)
    });
    assert.equal(compact.valid, true);
    assert.equal(spaced.valid, true);
    assert.notEqual(compact.requests[0].source.documentDigest, spaced.requests[0].source.documentDigest);
    assert.notEqual(compact.requests[0].adapter.catalogDigest, spaced.requests[0].adapter.catalogDigest);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("fails closed for malformed catalog, request IDs and missing workspace roots", async () => {
  const root = setup();
  try {
    const badCatalog = await build(root, { catalogJson: "{not-json" });
    assert.equal(badCatalog.valid, false);
    const badId = await build(root, { requestIdPrefix: "../unsafe" });
    assert.equal(badId.valid, false);
    const missingRoot = await build(root, { workspaceRootPath: path.join(root, "missing") });
    assert.equal(missingRoot.valid, false);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("binds requests to workspace content and ignores excluded secret files", async () => {
  const root = setup();
  try {
    fs.writeFileSync(path.join(root, "source.js"), "console.log('one')");
    fs.writeFileSync(path.join(root, ".env"), "TOKEN=first-secret");
    const first = await build(root);
    fs.writeFileSync(path.join(root, ".env"), "TOKEN=second-secret");
    const secretChanged = await build(root);
    assert.equal(first.valid, true);
    assert.equal(secretChanged.valid, true);
    assert.equal(first.requests[0].workspace.snapshotDigest, secretChanged.requests[0].workspace.snapshotDigest);

    fs.writeFileSync(path.join(root, "source.js"), "console.log('two')");
    const sourceChanged = await build(root);
    assert.notEqual(first.requests[0].workspace.snapshotDigest, sourceChanged.requests[0].workspace.snapshotDigest);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("refuses to build an approval request when workspace snapshot contains an unsafe symlink", async () => {
  const root = setup();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "uci-snapshot-outside-"));
  try {
    fs.writeFileSync(path.join(outside, "secret.txt"), "outside");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(root, "linked.txt"));
    const result = await build(root);
    assert.equal(result.valid, false);
    assert.equal(result.requests.length, 0);
    assert.ok(result.issues.some(issue => issue.code === "REQUEST_WORKSPACE_SNAPSHOT"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});
