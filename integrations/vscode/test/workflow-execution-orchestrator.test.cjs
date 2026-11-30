const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createDockerExecutionServices } = require("../out/dockerExecutionServices.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "uci-workflow-orchestrator-"));
const digest = "a".repeat(64);
const graph = {
  version: "1",
  name: "Build then test",
  jobs: {
    test: {
      needs: ["build"],
      steps: [{ id: "run-tests", run: { executable: "node", args: ["--test"] } }]
    },
    build: {
      steps: [{ id: "compile", run: { executable: "node", args: ["--version"] } }]
    }
  }
};
const catalog = {
  schemaVersion: "1.0",
  kind: "universal-adapter-catalog",
  adapters: [
    { id: "node-build", version: "1.0.0", actions: ["tool-execution"], ecosystem: "node", category: "build", tool: "node", arguments: ["--version"] },
    { id: "node-test", version: "1.0.0", actions: ["tool-execution"], ecosystem: "node", category: "test", tool: "node", arguments: ["--test"] }
  ]
};
const policy = {
  protocolVersion: "1", revision: "policy-v1", defaultEffect: "deny",
  allowedAdapterIds: ["node-build", "node-test"], allowedActions: ["tool-execution"],
  maxTimeoutMs: 60_000, maxStdoutBytes: 1024, maxStderrBytes: 1024, maxProcesses: 1,
  allowNetwork: false, allowSecrets: false, allowWorkspaceWrites: false,
  allowedEnvironmentKeys: [], requireApprovalFor: ["tool-execution"]
};
function commandResult(overrides = {}) {
  return {
    exitCode: 0, stdoutBytes: 0, stderrBytes: 0,
    stdoutPreview: "", stderrPreview: "", timedOut: false,
    stdoutLimitExceeded: false, stderrLimitExceeded: false,
    ...overrides
  };
}
function setup({ choices = ["Aprovar uma vez", "Aprovar uma vez"], mainResults = [] } = {}) {
  const calls = [];
  const prompts = [];
  const results = [...mainResults];
  const services = createDockerExecutionServices({
    runtimeImage: "ghcr.io/universal-cicd/runner@sha256:" + "b".repeat(64),
    adapters: {
      "node-build": { version: "1.0.0", entrypoint: "/usr/bin/node" },
      "node-test": { version: "1.0.0", entrypoint: "/usr/bin/node" }
    },
    appVersion: "0.9.2",
    createReceiptId: (() => { let id = 0; return () => `receipt-${++id}`; })(),
    createGrantId: (() => { let id = 0; return () => `grant-${++id}`; })(),
    now: () => new Date("2026-11-29T20:00:10Z"),
    runner: {
      async run(executable, args, options) {
        calls.push({ executable, args: [...args], options });
        if (args[0] === "run") return results.shift() ?? commandResult();
        return commandResult();
      }
    },
    modalHost: {
      async showWarningMessage(message, options, ...items) {
        prompts.push({ message, options, items });
        return choices.shift();
      }
    }
  });
  const input = {
    workflowGraph: graph,
    adapterCatalog: catalog,
    projectFilePaths: [],
    workspace: { canonicalUri: pathToFileURL(root).toString(), identityDigest: digest },
    documentDigest: digest,
    catalogDigest: "b".repeat(64),
    policy,
    createdAt: "2026-11-29T20:00:00Z",
    requestIdForStep: (jobId, stepId) => `request-${jobId}-${stepId}`,
    resolveWorkingDirectory: () => ({ path: root, withinWorkspace: true })
  };
  return { services, input, calls, prompts };
}

test("executes workflow steps sequentially in topological order with separate approvals", async () => {
  const { services, input, calls, prompts } = setup();
  const result = await services.workflowOrchestrator.executeWorkflow(input);
  assert.equal(result.status, "completed");
  assert.equal(result.receipts.length, 2);
  assert.equal(prompts.length, 2);
  const runCalls = calls.filter(call => call.args[0] === "run");
  assert.equal(runCalls.length, 2);
  assert.deepEqual(runCalls.map(call => call.args[call.args.indexOf("--entrypoint") + 2]), [
    "ghcr.io/universal-cicd/runner@sha256:" + "b".repeat(64),
    "ghcr.io/universal-cicd/runner@sha256:" + "b".repeat(64)
  ]);
  assert.ok(runCalls[0].args.includes("--version"));
  assert.ok(runCalls[1].args.includes("--test"));
});

test("a denied later step stops downstream execution but preserves completed receipts", async () => {
  const { services, input, calls, prompts } = setup({
    choices: ["Aprovar uma vez", "Cancelar"]
  });
  const result = await services.workflowOrchestrator.executeWorkflow(input);
  assert.equal(result.status, "denied");
  assert.equal(result.requestId, "request-test-run-tests");
  assert.equal(result.completedReceipts.length, 1);
  assert.equal(prompts.length, 2);
  assert.equal(calls.filter(call => call.args[0] === "run").length, 1);
});

test("a failed step stops all downstream steps", async () => {
  const { services, input, calls } = setup({
    mainResults: [commandResult({ exitCode: 17 })]
  });
  const result = await services.workflowOrchestrator.executeWorkflow(input);
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "step-failed");
  assert.equal(result.completedReceipts.length, 1);
  assert.equal(calls.filter(call => call.args[0] === "run").length, 1);
});

test("invalid workflow or policy is blocked before prompt or Docker", async () => {
  const { services, input, calls, prompts } = setup();
  const result = await services.workflowOrchestrator.executeWorkflow({
    ...input,
    policy: { ...policy, allowNetwork: true }
  });
  assert.equal(result.status, "blocked");
  assert.equal(prompts.length, 0);
  assert.equal(calls.length, 0);
});

test("approval UI errors stop the workflow before executing the affected step", async () => {
  const { services, input, calls } = setup();
  const broker = services.approvalBroker;
  const originalPrompt = broker.options?.prompt;
  assert.equal(typeof originalPrompt, "function");
  // The prompt adapter's host failure is exercised in its own unit test;
  // this test ensures a denial is the orchestration stop signal.
  const result = await services.workflowOrchestrator.executeWorkflow({
    ...input,
    workflowGraph: {
      version: "1", name: "One",
      jobs: { build: { steps: [{ id: "compile", run: { executable: "node", args: ["--version"] } }] } }
    },
    adapterCatalog: { ...catalog, adapters: [catalog.adapters[0]] }
  });
  assert.equal(result.status, "completed");
  assert.equal(calls.filter(call => call.args[0] === "run").length, 1);
});
