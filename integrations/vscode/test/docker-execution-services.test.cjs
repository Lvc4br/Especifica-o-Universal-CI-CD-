const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createDockerExecutionServices } = require("../out/dockerExecutionServices.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "uci-compose-test-"));
const digest = "a".repeat(64);
const request = {
  protocolVersion: "1", requestId: "req-compose-1", createdAt: "2026-11-29T20:00:00Z",
  workspace: { canonicalUri: pathToFileURL(root).toString(), identityDigest: digest },
  source: { format: "universal-workflow-graph", version: "1", documentDigest: digest, jobId: "build", stepId: "compile" },
  adapter: { id: "node-build", version: "1.0.0", catalogDigest: digest },
  invocation: { executableId: "node-build", args: ["--version"], workingDirectory: root, environmentKeys: [] },
  action: ["tool-execution"],
  limits: { timeoutMs: 30_000, maxStdoutBytes: 1024, maxStderrBytes: 1024, maxProcesses: 1 },
  policyRevision: "policy-v1"
};
const policy = {
  protocolVersion: "1", revision: "policy-v1", defaultEffect: "deny",
  allowedAdapterIds: ["node-build"], allowedActions: ["tool-execution"],
  maxTimeoutMs: 60_000, maxStdoutBytes: 1024, maxStderrBytes: 1024, maxProcesses: 1,
  allowNetwork: false, allowSecrets: false, allowWorkspaceWrites: false,
  allowedEnvironmentKeys: [], requireApprovalFor: ["tool-execution"]
};
function fakeRunner(calls) {
  return {
    async run(executable, args, options) {
      calls.push({ executable, args: [...args], options });
      return {
        exitCode: 0, stdoutBytes: 0, stderrBytes: 0,
        stdoutPreview: "", stderrPreview: "", timedOut: false,
        stdoutLimitExceeded: false, stderrLimitExceeded: false
      };
    }
  };
}
function createServices({ choice = "Aprovar uma vez", calls = [] } = {}) {
  const services = createDockerExecutionServices({
    runtimeImage: "ghcr.io/universal-cicd/runner@sha256:" + "b".repeat(64),
    adapters: { "node-build": { version: "1.0.0", entrypoint: "/usr/bin/node" } },
    appVersion: "0.9.2",
    createReceiptId: () => "receipt-compose-1",
    createGrantId: () => "grant-compose-1",
    now: () => new Date("2026-11-29T20:00:10Z"),
    runner: fakeRunner(calls),
    modalHost: {
      async showWarningMessage(message, options, ...items) {
        assert.equal(options.modal, true);
        assert.ok(message.toLowerCase().includes("a execução ainda não começou"));
        assert.deepEqual(items, ["Aprovar uma vez"]);
        assert.ok(options.detail.includes("Imagem runtime: ghcr.io/universal-cicd/runner@sha256:"));
        assert.ok(options.detail.includes("Rede: desabilitada"));
        assert.ok(options.detail.includes("Workspace: somente leitura"));
        assert.ok(options.detail.includes("arquivos sensíveis presentes no workspace continuam legíveis"));
        return choice;
      }
    }
  });
  return services;
}

test("composes modal approval, one-time grant, Docker provider and receipt coordinator", async () => {
  const calls = [];
  const services = createServices({ calls });
  const approval = await services.approvalBroker.requestApproval(request, policy);
  assert.equal(approval.status, "approved");
  const execution = await services.coordinator.executeApproved(
    request, policy, approval.grant.grantId
  );
  assert.equal(execution.status, "completed");
  assert.equal(execution.receipt.grantId, "grant-compose-1");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].args[0], "run");
  assert.equal(calls[1].args[0], "ps");
});

test("a denied modal never starts Docker", async () => {
  const calls = [];
  const services = createServices({ choice: "Cancelar", calls });
  const approval = await services.approvalBroker.requestApproval(request, policy);
  assert.deepEqual(approval, { status: "denied" });
  assert.equal(calls.length, 0);
});

test("invalid policy is rejected before showing the modal or starting Docker", async () => {
  const calls = [];
  const services = createServices({ calls });
  await assert.rejects(() => services.approvalBroker.requestApproval(request, {
    ...policy, allowNetwork: true
  }), /Execution policy is invalid/);
  assert.equal(calls.length, 0);
});

test.after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});
