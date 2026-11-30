const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  createLocalDefaultDenyPolicy,
  executeWorkflowInSandbox
} = require("../out/sandboxExecutionCommand.js");

function settings(overrides = {}) {
  return {
    enabled: true,
    runtimeImage: "ghcr.io/example/runner@sha256:" + "b".repeat(64),
    adapters: { "node-lint": { version: "1.0.0", entrypoint: "/usr/bin/node" } },
    dockerExecutable: "docker",
    maxTimeoutSeconds: 300,
    memoryMb: 512,
    cpuCount: 1,
    tmpfsMb: 64,
    maxProcesses: 4,
    ...overrides
  };
}
function outputLog() {
  const lines = [];
  return { lines, clear() { lines.length = 0; }, appendLine(line) { lines.push(line); }, show() {} };
}
function host(overrides = {}) {
  const log = outputLog();
  return {
    workspace: {
      scheme: "file",
      uri: "file:///workspace",
      fsPath: "/workspace",
      name: "workspace"
    },
    settings: settings(),
    output: log,
    async selectWorkflowGraph() { return undefined; },
    async findProjectFiles() { return []; },
    async showApprovalModal() { return "Cancelar"; },
    async showWarningMessage() { return undefined; },
    async showInformationMessage() {},
    async showErrorMessage() {},
    async openSettings() {},
    ...overrides,
    log
  };
}

test("builds a strict default-deny local policy and binds revision to runtime config", () => {
  const config = settings();
  const policy = createLocalDefaultDenyPolicy(config);
  assert.equal(policy.defaultEffect, "deny");
  assert.deepEqual(policy.allowedAdapterIds, ["node-lint"]);
  assert.deepEqual(policy.allowedActions, ["tool-execution"]);
  assert.equal(policy.allowNetwork, false);
  assert.equal(policy.allowSecrets, false);
  assert.equal(policy.allowWorkspaceWrites, false);
  assert.deepEqual(policy.allowedEnvironmentKeys, []);
  assert.deepEqual(policy.requireApprovalFor, ["tool-execution"]);
  assert.notEqual(
    policy.revision,
    createLocalDefaultDenyPolicy({ ...config, runtimeImage: "ghcr.io/example/runner@sha256:" + "c".repeat(64) }).revision
  );
  assert.throws(() => createLocalDefaultDenyPolicy({ ...config, maxProcesses: 99 }), /maxProcesses/);
});

test("execution is disabled by default and does not select files or start a runner", async () => {
  let selected = false;
  const h = host({
    settings: settings({ enabled: false }),
    async selectWorkflowGraph() { selected = true; return undefined; }
  });
  const result = await executeWorkflowInSandbox(h, {
    extensionPath: "/extension",
    appVersion: "0.9.2"
  });
  assert.deepEqual(result, { status: "disabled" });
  assert.equal(selected, false);
});

test("remote workspaces are blocked before file selection", async () => {
  let selected = false;
  const h = host({
    workspace: { scheme: "vscode-remote", uri: "vscode-remote://ssh-remote/workspace", fsPath: "/workspace", name: "remote" },
    async selectWorkflowGraph() { selected = true; return undefined; }
  });
  const result = await executeWorkflowInSandbox(h, {
    extensionPath: "/extension",
    appVersion: "0.9.2"
  });
  assert.equal(result.status, "blocked");
  assert.equal(selected, false);
});

test("denying the first modal prevents Docker execution", async () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "uci-sandbox-command-workspace-"));
  const extensionRoot = fs.mkdtempSync(path.join(os.tmpdir(), "uci-sandbox-command-extension-"));
  try {
    const workflowPath = path.join(workspaceRoot, "workflow.json");
    fs.writeFileSync(workflowPath, JSON.stringify({
      version: "1",
      name: "Local lint",
      jobs: {
        quality: {
          steps: [{ id: "lint", run: { executable: "node", args: ["--version"] } }]
        }
      }
    }));
    const catalogPath = path.join(
      extensionRoot, "out", "node_modules", "@universal-cicd", "contracts", "adapter-catalog.json"
    );
    fs.mkdirSync(path.dirname(catalogPath), { recursive: true });
    fs.writeFileSync(catalogPath, JSON.stringify({
      schemaVersion: "1.0",
      kind: "universal-adapter-catalog",
      adapters: [{
        id: "node-lint", ecosystem: "node", category: "quality",
        version: "1.0.0", actions: ["tool-execution"],
        tool: "node", arguments: ["--version"]
      }]
    }));

    let promptCount = 0;
    const h = host({
      workspace: {
        scheme: "file",
        uri: pathToFileURL(workspaceRoot).toString(),
        fsPath: workspaceRoot,
        name: "local"
      },
      async selectWorkflowGraph() { return workflowPath; },
      async findProjectFiles() { return []; },
      async showApprovalModal() { promptCount += 1; return "Cancelar"; }
    });
    const result = await executeWorkflowInSandbox(h, {
      extensionPath: extensionRoot,
      appVersion: "0.9.2"
    });
    assert.equal(result.status, "denied");
    assert.equal(result.completedSteps, 0);
    assert.equal(promptCount, 1);
    assert.ok(h.log.lines.some(line => line.includes("interrompida por recusa")));
  } finally {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
    fs.rmSync(extensionRoot, { recursive: true, force: true });
  }
});

test("rejects a symlinked workflow file before requesting approval", async () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), "uci-sandbox-symlink-workspace-"));
  const extensionRoot = fs.mkdtempSync(path.join(os.tmpdir(), "uci-sandbox-symlink-extension-"));
  const outsideRoot = fs.mkdtempSync(path.join(os.tmpdir(), "uci-sandbox-symlink-outside-"));
  try {
    const outsideWorkflow = path.join(outsideRoot, "workflow.json");
    fs.writeFileSync(outsideWorkflow, JSON.stringify({
      version: "1", name: "External",
      jobs: { quality: { steps: [{ id: "lint", run: { executable: "node", args: ["--version"] } }] } }
    }));
    const linkedWorkflow = path.join(workspaceRoot, "linked-workflow.json");
    fs.symlinkSync(outsideWorkflow, linkedWorkflow);

    const catalogPath = path.join(
      extensionRoot, "out", "node_modules", "@universal-cicd", "contracts", "adapter-catalog.json"
    );
    fs.mkdirSync(path.dirname(catalogPath), { recursive: true });
    fs.writeFileSync(catalogPath, JSON.stringify({
      schemaVersion: "1.0",
      kind: "universal-adapter-catalog",
      adapters: [{
        id: "node-lint", ecosystem: "node", category: "quality",
        version: "1.0.0", actions: ["tool-execution"],
        tool: "node", arguments: ["--version"]
      }]
    }));

    let prompts = 0;
    const h = host({
      workspace: {
        scheme: "file",
        uri: pathToFileURL(workspaceRoot).toString(),
        fsPath: workspaceRoot,
        name: "local"
      },
      async selectWorkflowGraph() { return linkedWorkflow; },
      async findProjectFiles() { return []; },
      async showApprovalModal() { prompts += 1; return "Aprovar uma vez"; }
    });
    const result = await executeWorkflowInSandbox(h, {
      extensionPath: extensionRoot,
      appVersion: "0.9.2"
    });
    assert.equal(result.status, "blocked");
    assert.equal(prompts, 0);
  } finally {
    fs.rmSync(workspaceRoot, { recursive: true, force: true });
    fs.rmSync(extensionRoot, { recursive: true, force: true });
    fs.rmSync(outsideRoot, { recursive: true, force: true });
  }
});
