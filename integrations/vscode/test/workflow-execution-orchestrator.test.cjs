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

test("fails closed before the first Docker execution when workspace files can expose secrets", async () => {
  const { services, input, calls, prompts } = setup();
  const result = await services.workflowOrchestrator.executeWorkflow(input);
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "provider-workspace-files-may-expose-secrets");
  assert.equal(result.completedSteps.length, 0);
  assert.equal(prompts.length, 1);
  assert.equal(calls.filter(call => call.args[0] === "run").length, 0);
});

test("workspace secret gate stops the workflow before requesting later approvals", async () => {
  const { services, input, calls, prompts } = setup({
    choices: ["Aprovar uma vez", "Cancelar"]
  });
  const result = await services.workflowOrchestrator.executeWorkflow(input);
  assert.equal(result.status, "failed");
  assert.equal(result.requestId, "request-build-compile");
  assert.equal(result.reason, "provider-workspace-files-may-expose-secrets");
  assert.equal(result.completedSteps.length, 0);
  assert.equal(prompts.length, 1);
  assert.equal(calls.filter(call => call.args[0] === "run").length, 0);
});

test("workspace secret gate takes precedence over adapter execution failures", async () => {
  const { services, input, calls, prompts } = setup({
    mainResults: [commandResult({ exitCode: 17 })]
  });
  const result = await services.workflowOrchestrator.executeWorkflow(input);
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "provider-workspace-files-may-expose-secrets");
  assert.equal(result.completedSteps.length, 0);
  assert.equal(prompts.length, 1);
  assert.equal(calls.filter(call => call.args[0] === "run").length, 0);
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

test("approval UI errors stop the workflow before invoking the coordinator", async () => {
  const { WorkflowExecutionOrchestrator } = require("../out/workflowExecutionOrchestrator.js");
  let executed = false;
  const orchestrator = new WorkflowExecutionOrchestrator(
    { async requestApproval() { throw new Error("UI unavailable"); } },
    { async executeApproved() { executed = true; throw new Error("must not execute"); } }
  );
  const { input } = setup();
  const result = await orchestrator.executeWorkflow(input);
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "approval-prompt-error");
  assert.equal(executed, false);
});

test("provider exceptions stop downstream steps and preserve completed receipts", async () => {
  const { WorkflowExecutionOrchestrator } = require("../out/workflowExecutionOrchestrator.js");
  let count = 0;
  const fakeBroker = {
    async requestApproval() {
      return {
        status: "approved",
        grant: { grantId: `grant-${++count}` }
      };
    }
  };
  const fakeCoordinator = {
    async executeApproved() {
      throw new Error("sandbox unavailable");
    }
  };
  const orchestrator = new WorkflowExecutionOrchestrator(fakeBroker, fakeCoordinator);
  const { input } = setup();
  const result = await orchestrator.executeWorkflow(input);
  assert.equal(result.status, "failed");
  assert.equal(result.reason, "execution-provider-error");
  assert.equal(result.completedSteps.length, 0);
  assert.equal(count, 1);
});

