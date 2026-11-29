const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { HostApprovalGrantStore } = require("../out/executionAuthorization.js");
const { TrustedProcessRunner } = require("../out/trustedProcessRunner.js");
const { createHostExecutionCoordinator } = require("../out/hostExecutionCoordinator.js");

const digest = "a".repeat(64);
function policy() {
  return {
    protocolVersion: "1", revision: "policy-1", defaultEffect: "deny",
    allowedAdapterIds: ["node-test"], allowedActions: ["read-only", "tool-execution"],
    maxTimeoutMs: 10_000, maxStdoutBytes: 1024, maxStderrBytes: 1024,
    maxProcesses: 1, allowNetwork: false, allowSecrets: false,
    allowWorkspaceWrites: false, allowedEnvironmentKeys: [],
    requireApprovalFor: ["tool-execution"]
  };
}
function graph() {
  return {
    version: "1", name: "Coordinator test",
    jobs: {
      test: { steps: [{
        id: "test-step",
        run: { executable: "attacker-command", args: ["malicious"], env: { API_TOKEN: "must-not-copy" } }
      }] }
    }
  };
}
async function fixture(choice = "approve") {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "uci-cicd-coordinator-"));
  const grantStore = new HostApprovalGrantStore();
  const currentPolicy = policy();
  const context = {
    workspaceIdentityDigest: digest,
    policyRevision: currentPolicy.revision,
    adapterId: "node-test",
    adapterVersion: "1.0.0",
    catalogDigest: digest
  };
  const runner = new TrustedProcessRunner({
    grantStore,
    resolveExecutable: async id => {
      assert.equal(id, "node-runtime");
      return process.execPath;
    },
    resolveWorkspaceRoot: async () => root,
    validateWorkspaceIdentity: async workspace => workspace.identityDigest === digest,
    validateAdapter: async adapter => adapter.id === "node-test" && adapter.version === "1.0.0" && adapter.catalogDigest === digest,
    resolveEnvironment: async keys => {
      assert.deepEqual(keys, []);
      return {};
    },
    redactOutput: text => text,
    appVersion: "test-1.0.0"
  });
  let preview;
  const coordinator = createHostExecutionCoordinator({
    grantStore,
    runner,
    getPolicy: () => currentPolicy,
    getCurrentContext: () => context,
    resolveAdapter: id => id === "test-step" ? ({
      id: "node-test", version: "1.0.0", catalogDigest: digest,
      executableId: "node-runtime", displayName: "Node test adapter",
      effectsKnown: true, knownSideEffects: ["Runs a host-built Node test command"],
      mayRunProjectCode: true,
      async buildInvocation() {
        return {
          args: ["-e", "process.stdout.write('coordinated')"],
          workingDirectory: root,
          environmentKeys: []
        };
      }
    }) : undefined,
    showModal: async value => {
      preview = value;
      return choice;
    }
  });
  return {
    root, grantStore, coordinator, getPreview: () => preview,
    execute: () => coordinator.execute({
      graph: graph(), jobId: "test", stepId: "test-step",
      canonicalWorkspaceUri: "file:///workspace",
      workspaceRoot: root, workspaceIdentityDigest: digest,
      now: () => new Date("2026-11-29T12:00:00.000Z")
    }),
    cleanup: () => fs.rm(root, { recursive: true, force: true })
  };
}

test("coordinates trusted request, exact approval preview, private grant consumption and execution", async () => {
  const f = await fixture("approve");
  try {
    const result = await f.execute();
    assert.equal(result.status, "completed");
    assert.equal(result.receipt.outcome, "succeeded");
    assert.equal(result.receipt.stdout.redactedPreview, "coordinated");
    assert.equal(f.grantStore.pendingCount, 0);
    assert.equal(f.getPreview().adapter, "Node test adapter");
    assert.equal(f.getPreview().executableId, "node-runtime");
    assert.equal(f.getPreview().args[1], JSON.stringify("process.stdout.write('coordinated')"));
    assert.equal(f.getPreview().warning.includes("may run project-defined"), true);
  } finally { await f.cleanup(); }
});

test("denial and cancellation never launch a process", async () => {
  for (const choice of ["deny", "dismiss"]) {
    const f = await fixture(choice);
    try {
      const result = await f.execute();
      assert.equal(result.status, choice === "deny" ? "denied" : "cancelled");
      assert.equal(f.grantStore.pendingCount, 0);
    } finally { await f.cleanup(); }
  }
});

test("runner preflight failure revokes the approved but unconsumed grant", async () => {
  const f = await fixture("approve");
  try {
    const grantStore = new HostApprovalGrantStore();
    const runner = new TrustedProcessRunner({
      grantStore,
      resolveExecutable: async () => process.execPath,
      resolveWorkspaceRoot: async () => path.join(f.root, "missing-root"),
      validateWorkspaceIdentity: async workspace => workspace.identityDigest === digest,
      validateAdapter: async adapter => adapter.id === "node-test" && adapter.version === "1.0.0" && adapter.catalogDigest === digest,
      resolveEnvironment: async () => ({}),
      redactOutput: text => text,
      appVersion: "test"
    });
    const coordinator = createHostExecutionCoordinator({
      grantStore, runner,
      getPolicy: policy,
      getCurrentContext: () => ({
        workspaceIdentityDigest: digest, policyRevision: "policy-1",
        adapterId: "node-test", adapterVersion: "1.0.0", catalogDigest: digest
      }),
      resolveAdapter: () => ({
        id: "node-test", version: "1.0.0", catalogDigest: digest,
        executableId: "node-runtime", displayName: "Node",
        effectsKnown: true, knownSideEffects: [], mayRunProjectCode: false,
        async buildInvocation() {
          return { executableId: "node-runtime", args: ["-e", "process.exit(0)"], workingDirectory: f.root, environmentKeys: [] };
        }
      }),
      showModal: async () => "approve"
    });
    const result = await coordinator.execute({
      graph: graph(), jobId: "test", stepId: "test-step",
      canonicalWorkspaceUri: "file:///workspace", workspaceRoot: f.root,
      workspaceIdentityDigest: digest
    });
    assert.equal(result.status, "blocked");
    assert.equal(grantStore.pendingCount, 0);
  } finally { await f.cleanup(); }
});

test("blocked context or stale policy prevents the approval prompt", async () => {
  const f = await fixture("approve");
  try {
    // Replace context with a mismatched policy revision through a separate coordinator.
    const grantStore = new HostApprovalGrantStore();
    const runner = new TrustedProcessRunner({
      grantStore,
      resolveExecutable: async () => process.execPath,
      resolveWorkspaceRoot: async () => f.root,
      validateWorkspaceIdentity: async workspace => workspace.identityDigest === digest,
      validateAdapter: async adapter => adapter.id === "node-test" && adapter.version === "1.0.0" && adapter.catalogDigest === digest,
      resolveEnvironment: async () => ({}),
      redactOutput: text => text,
      appVersion: "test"
    });
    let prompted = false;
    const coordinator = createHostExecutionCoordinator({
      grantStore, runner, getPolicy: policy,
      getCurrentContext: () => ({
        workspaceIdentityDigest: digest, policyRevision: "stale",
        adapterId: "node-test", adapterVersion: "1.0.0", catalogDigest: digest
      }),
      resolveAdapter: () => ({
        id: "node-test", version: "1.0.0", catalogDigest: digest,
        executableId: "node-runtime", displayName: "Node",
        effectsKnown: true, knownSideEffects: [], mayRunProjectCode: false,
        async buildInvocation() { return { executableId: "node-runtime", args: [], workingDirectory: f.root, environmentKeys: [] }; }
      }),
      showModal: async () => { prompted = true; return "approve"; }
    });
    const result = await coordinator.execute({
      graph: graph(), jobId: "test", stepId: "test-step",
      canonicalWorkspaceUri: "file:///workspace", workspaceRoot: f.root,
      workspaceIdentityDigest: digest
    });
    assert.equal(result.status, "blocked");
    assert.equal(prompted, false);
    assert.equal(grantStore.pendingCount, 0);
  } finally { await f.cleanup(); }
});
