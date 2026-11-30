const test = require("node:test");
const assert = require("node:assert/strict");
const builder = require("../dist/trusted-execution-request-builder.js");

const digest = "a".repeat(64);
const graph = {
  version: "1",
  name: "Trusted build",
  jobs: {
    build: {
      steps: [
        { id: "compile", run: { executable: "node", args: ["--version"] } },
        { id: "test", timeoutSeconds: 30, run: { executable: "node", args: ["--test"] } }
      ]
    }
  }
};
const catalog = {
  schemaVersion: "1.0",
  kind: "universal-adapter-catalog",
  adapters: [
    { id: "node-version", version: "1.0.0", actions: ["tool-execution"], ecosystem: "node", category: "build", tool: "node", arguments: ["--version"] },
    { id: "node-test", version: "2.1.0", actions: ["tool-execution"], ecosystem: "node", category: "test", tool: "node", arguments: ["--test"] }
  ]
};
const policy = {
  protocolVersion: "1",
  revision: "policy-v1",
  defaultEffect: "deny",
  allowedAdapterIds: ["node-version", "node-test"],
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
function input(overrides = {}) {
  return {
    workflowGraph: graph,
    adapterCatalog: catalog,
    projectFilePaths: [],
    workspace: { canonicalUri: "file:///workspace", identityDigest: digest },
    documentDigest: digest,
    catalogDigest: "b".repeat(64),
    policy,
    createdAt: "2026-11-29T20:00:00Z",
    requestIdForStep: (jobId, stepId) => `req-${jobId}-${stepId}`,
    resolveWorkingDirectory: ({ relativePath }) => ({
      path: relativePath === "." ? "/workspace" : `/workspace/${relativePath}`,
      withinWorkspace: true
    }),
    ...overrides
  };
}

test("builds one host-owned request per graph step using trusted adapter identity", () => {
  const result = builder.buildTrustedExecutionRequests(input());
  assert.equal(result.valid, true, JSON.stringify(result.issues));
  assert.equal(result.requests.length, 2);
  assert.equal(result.requests[0].invocation.executableId, "node-version");
  assert.deepEqual(result.requests[0].invocation.args, ["--version"]);
  assert.equal(result.requests[0].adapter.version, "1.0.0");
  assert.equal(result.requests[0].source.jobId, "build");
  assert.equal(result.requests[0].source.stepId, "compile");
  assert.deepEqual(result.requests[0].invocation.environmentKeys, []);
  assert.equal(result.requests[1].limits.timeoutMs, 30_000);
});

test("rejects commands that do not exactly match one catalog adapter", () => {
  const result = builder.buildTrustedExecutionRequests(input({
    workflowGraph: {
      ...graph,
      jobs: { build: { steps: [{ id: "bad", run: { executable: "node", args: ["--version", "&&", "whoami"] } }] } }
    }
  }));
  assert.equal(result.valid, false);
  assert.equal(result.requests.length, 0);
  assert.ok(result.issues.some(issue => issue.code === "CONVERSION_UNSUPPORTED_COMMAND"));
});

test("requires adapter version and explicit action classification", () => {
  const missing = { ...catalog, adapters: [{ ...catalog.adapters[0], version: undefined, actions: undefined }] };
  const result = builder.buildTrustedExecutionRequests(input({
    workflowGraph: { version: "1", name: "One", jobs: { build: { steps: [{ id: "compile", run: { executable: "node", args: ["--version"] } }] } } },
    adapterCatalog: missing
  }));
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => issue.code === "EXECUTION_ADAPTER_METADATA"));
});

test("enforces default-deny adapter and action allowlists", () => {
  const deniedAdapter = builder.buildTrustedExecutionRequests(input({
    policy: { ...policy, allowedAdapterIds: ["node-test"] }
  }));
  assert.equal(deniedAdapter.valid, false);
  assert.ok(deniedAdapter.issues.some(issue => issue.code === "EXECUTION_ADAPTER_DENIED"));

  const deniedAction = builder.buildTrustedExecutionRequests(input({
    adapterCatalog: { ...catalog, adapters: [{ ...catalog.adapters[0], actions: ["network-access"] }] },
    workflowGraph: { version: "1", name: "One", jobs: { build: { steps: [{ id: "compile", run: { executable: "node", args: ["--version"] } }] } } }
  }));
  assert.equal(deniedAction.valid, false);
  assert.ok(deniedAction.issues.some(issue => issue.code === "EXECUTION_ACTION_DENIED"));
});

test("never copies environment values into execution requests", () => {
  const result = builder.buildTrustedExecutionRequests(input({
    workflowGraph: {
      version: "1", name: "One",
      jobs: { build: { steps: [{ id: "compile", run: { executable: "node", args: ["--version"], env: { TOKEN: "secret-value" } } }] } }
    }
  }));
  assert.equal(result.valid, false);
  assert.equal(result.requests.length, 0);
});

test("requires the host to confirm working-directory containment", () => {
  const result = builder.buildTrustedExecutionRequests(input({
    resolveWorkingDirectory: () => ({ path: "/outside", withinWorkspace: false })
  }));
  assert.equal(result.valid, false);
  assert.ok(result.issues.some(issue => issue.code === "EXECUTION_WORKDIR_ESCAPE"));
});

test("rejects unsafe relative working directories and policy-exceeding timeouts", () => {
  const unsafe = builder.buildTrustedExecutionRequests(input({
    workflowGraph: {
      version: "1", name: "One",
      jobs: { build: { steps: [{ id: "compile", run: { executable: "node", args: ["--version"], cwd: "../outside" } }] } }
    }
  }));
  assert.equal(unsafe.valid, false);
  assert.ok(unsafe.issues.some(issue => issue.code === "CONVERSION_WORKING_DIRECTORY"));

  const timeout = builder.buildTrustedExecutionRequests(input({
    workflowGraph: {
      version: "1", name: "One",
      jobs: { build: { steps: [{ id: "compile", timeoutSeconds: 120, run: { executable: "node", args: ["--version"] } }] } }
    }
  }));
  assert.equal(timeout.valid, false);
  assert.ok(timeout.issues.some(issue => issue.code === "EXECUTION_TIMEOUT_DENIED"));
});

test("fails closed when policy, digests or host request IDs are invalid", () => {
  const badPolicy = builder.buildTrustedExecutionRequests(input({
    policy: { ...policy, allowNetwork: true }
  }));
  assert.equal(badPolicy.valid, false);
  const badDigest = builder.buildTrustedExecutionRequests(input({ documentDigest: "bad" }));
  assert.equal(badDigest.valid, false);
  assert.equal(badDigest.requests.length, 0);
  const badId = builder.buildTrustedExecutionRequests(input({ requestIdForStep: () => "not a valid id" }));
  assert.equal(badId.valid, false);
  assert.equal(badId.requests.length, 0);
});

test("rejects missing workspace identity, invalid source digests and invalid timestamps", () => {
  assert.equal(builder.buildTrustedExecutionRequests(input({
    workspace: { canonicalUri: "", identityDigest: digest }
  })).valid, false);
  assert.equal(builder.buildTrustedExecutionRequests(input({
    catalogDigest: "not-a-digest"
  })).valid, false);
  assert.equal(builder.buildTrustedExecutionRequests(input({
    createdAt: "not-a-date"
  })).valid, false);
});

test("orders execution requests by validated topological workflow order", () => {
  const graphWithReverseInsertion = {
    version: "1",
    name: "Ordered",
    jobs: {
      deploy: {
        needs: ["build"],
        steps: [{ id: "publish", run: { executable: "node", args: ["--deploy"] } }]
      },
      build: {
        steps: [{ id: "compile", run: { executable: "node", args: ["--version"] } }]
      }
    }
  };
  const catalogWithDeploy = {
    ...catalog,
    adapters: [
      ...catalog.adapters,
      { id: "node-deploy", version: "1.0.0", actions: ["tool-execution"], ecosystem: "node", category: "delivery", tool: "node", arguments: ["--deploy"] }
    ]
  };
  const result = builder.buildTrustedExecutionRequests(input({
    workflowGraph: graphWithReverseInsertion,
    adapterCatalog: catalogWithDeploy,
    policy: { ...policy, allowedAdapterIds: ["node-version", "node-test", "node-deploy"] }
  }));
  assert.equal(result.valid, true, JSON.stringify(result.issues));
  assert.deepEqual(result.requests.map(item => item.source.jobId), ["build", "deploy"]);
});

test("accepts Windows workspace paths without treating separators as control characters", () => {
  const result = builder.buildTrustedExecutionRequests(input({
    resolveWorkingDirectory: () => ({
      path: "C:" + String.fromCharCode(92) + "workspace",
      withinWorkspace: true
    })
  }));
  assert.equal(result.valid, true, JSON.stringify(result.issues));
});
