const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  createExecutionRequestDigest,
  HostApprovalGrantStore
} = require("../out/executionAuthorization.js");
const runnerModule = import("../out/trustedProcessRunner.js");

const digest = "a".repeat(64);
function makePolicy(overrides = {}) {
  return {
    protocolVersion: "1", revision: "policy-1", defaultEffect: "deny",
    allowedAdapterIds: ["node-test"], allowedActions: ["read-only", "tool-execution"],
    maxTimeoutMs: 10_000, maxStdoutBytes: 1024, maxStderrBytes: 1024,
    maxProcesses: 1, allowNetwork: false, allowSecrets: false,
    allowWorkspaceWrites: false, allowedEnvironmentKeys: ["CI"],
    requireApprovalFor: ["tool-execution"], ...overrides
  };
}
function makeRequest(root, args = ["-e", "process.stdout.write('hello')"], overrides = {}) {
  return {
    protocolVersion: "1", requestId: "runner-request-1", createdAt: "2026-11-29T12:00:00.000Z",
    workspace: { canonicalUri: "file:///workspace", identityDigest: digest },
    source: { format: "universal-workflow-graph", version: "1", documentDigest: digest, jobId: "test", stepId: "run" },
    adapter: { id: "node-test", version: "1.0.0", catalogDigest: digest },
    invocation: { executableId: "node-runtime", args, workingDirectory: root, environmentKeys: [] },
    action: ["read-only", "tool-execution"],
    limits: { timeoutMs: 2_000, maxStdoutBytes: 1024, maxStderrBytes: 1024, maxProcesses: 1 },
    policyRevision: "policy-1",
    ...overrides
  };
}
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "uci-cicd-runner-"));
  const grantStore = new HostApprovalGrantStore();
  const now = 10_000;
  const dependencies = {
    grantStore,
    resolveExecutable: async id => {
      assert.equal(id, "node-runtime");
      return process.execPath;
    },
    resolveWorkspaceRoot: async uri => {
      assert.equal(uri, "file:///workspace");
      return root;
    },
    validateWorkspaceIdentity: async workspace => workspace.identityDigest === digest,
    validateAdapter: async adapter => adapter.id === "node-test" && adapter.version === "1.0.0" && adapter.catalogDigest === digest,
    resolveEnvironment: async keys => {
      assert.deepEqual(keys, []);
      return {};
    },
    redactOutput: text => text.replace(/secret/gi, "[REDACTED]"),
    appVersion: "test-1.0.0",
    now: () => now
  };
  return { root, grantStore, dependencies, cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}
function issueGrant(store, request, now = 10_000) {
  return store.issueAfterExplicitApproval(request, {
    confirmed: true,
    source: "trusted-host-ui",
    requestDigest: createExecutionRequestDigest(request)
  }, { now, ttlMs: 60_000 });
}

test("runs trusted executable without shell and returns a bounded redacted receipt", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const request = makeRequest(f.root, ["-e", "process.stdout.write('hello secret world')"]);
    request.limits.maxStdoutBytes = 12;
    const grant = issueGrant(f.grantStore, request);
    const runner = new TrustedProcessRunner(f.dependencies);
    const receipt = await runner.run({ request, policy: makePolicy() });
    assert.equal(receipt.outcome, "succeeded");
    assert.equal(receipt.exitCode, 0);
    assert.equal(receipt.stdout.bytes, 18);
    assert.equal(receipt.stdout.truncated, true);
    assert.equal(receipt.stdout.redactedPreview, "hello [REDACTED]");
    assert.equal(receipt.grantId, grant.grantId);
    assert.match(receipt.requestDigest, /^[a-f0-9]{64}$/);
  } finally { await f.cleanup(); }
});

test("passes shell metacharacters as a literal argument, never through a shell", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const literal = "; echo hacked";
    const request = makeRequest(f.root, ["-e", "process.stdout.write(process.argv[1])", literal]);
    const grant = issueGrant(f.grantStore, request);
    const runner = new TrustedProcessRunner(f.dependencies);
    const receipt = await runner.run({ request, policy: makePolicy() });
    assert.equal(receipt.outcome, "succeeded");
    assert.equal(receipt.stdout.redactedPreview, literal);
  } finally { await f.cleanup(); }
});

test("rejects missing or already consumed grants before spawning", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    let spawnCalls = 0;
    const runner = new TrustedProcessRunner({
      ...f.dependencies,
      spawnProcess: (...args) => {
        spawnCalls += 1;
        return require("node:child_process").spawn(...args);
      }
    });
    const request = makeRequest(f.root);
    await assert.rejects(() => runner.run({ request, policy: makePolicy() }), /approval is missing/);
    assert.equal(spawnCalls, 0);
    const grant = issueGrant(f.grantStore, request);
    const input = { request, policy: makePolicy() };
    await runner.run(input);
    await assert.rejects(() => runner.run(input), /approval is missing/);
    assert.equal(spawnCalls, 1);
  } finally { await f.cleanup(); }
});

test("rejects elevated or stale policy before consuming the grant", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const request = makeRequest(f.root);
    const grant = issueGrant(f.grantStore, request);
    const runner = new TrustedProcessRunner(f.dependencies);
    await assert.rejects(() => runner.run({
      request,
      policy: makePolicy({ allowNetwork: true })
    }), /blocked by host policy/);
    assert.equal(f.grantStore.pendingCount, 1);
  } finally { await f.cleanup(); }
});

test("rejects physical workspace escapes and relative executable paths", async () => {
  const f = await fixture();
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "uci-cicd-outside-"));
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const request = makeRequest(f.root);
    request.invocation.workingDirectory = outside;
    const grant = issueGrant(f.grantStore, request);
    const runner = new TrustedProcessRunner(f.dependencies);
    await assert.rejects(() => runner.run({
      request, policy: makePolicy()
    }), /outside the physical workspace/);
    assert.equal(f.grantStore.pendingCount, 1);

    const validRequest = makeRequest(f.root);
    const validGrant = issueGrant(f.grantStore, validRequest);
    const badExecutable = new TrustedProcessRunner({
      ...f.dependencies,
      resolveExecutable: async () => "node"
    });
    await assert.rejects(() => badExecutable.run({
      request: validRequest, policy: makePolicy()
    }), /absolute path/);
  } finally {
    await f.cleanup();
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test("kills a timed-out child and records timed-out outcome", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const request = makeRequest(f.root, ["-e", "setTimeout(() => {}, 5000)"]);
    request.limits.timeoutMs = 100;
    const grant = issueGrant(f.grantStore, request);
    const runner = new TrustedProcessRunner({
      ...f.dependencies,
      terminateProcessTree: async child => { child.kill("SIGKILL"); }
    });
    const receipt = await runner.run({ request, policy: makePolicy() });
    assert.equal(receipt.outcome, "timed-out");
  } finally { await f.cleanup(); }
});

test("does not inherit ambient environment and rejects extra environment values", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const request = makeRequest(f.root, ["-e", "process.stdout.write(process.env.PATH || 'empty')"]);
    const grant = issueGrant(f.grantStore, request);
    const runner = new TrustedProcessRunner({
      ...f.dependencies,
      resolveEnvironment: async () => ({ PATH: "/attacker/path" })
    });
    await assert.rejects(() => runner.run({
      request, policy: makePolicy()
    }), /environment resolver/);
    assert.equal(f.grantStore.pendingCount, 1);
  } finally { await f.cleanup(); }
});

test("serializes runs per runner instance", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const request = makeRequest(f.root, ["-e", "setTimeout(() => process.stdout.write('done'), 250)"]);
    const grant = issueGrant(f.grantStore, request);
    const runner = new TrustedProcessRunner(f.dependencies);
    const first = runner.run({ request, policy: makePolicy() });
    await new Promise(resolve => setTimeout(resolve, 50));
    const secondRequest = makeRequest(f.root);
    const secondGrant = issueGrant(f.grantStore, secondRequest);
    await assert.rejects(() => runner.run({
      request: secondRequest, policy: makePolicy()
    }), /already running/);
    await first;
  } finally { await f.cleanup(); }
});

test("rejects secret-like environment keys even when accidentally allowlisted", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const request = makeRequest(f.root);
    request.invocation.environmentKeys = ["CI_TOKEN"];
    const policy = makePolicy({ allowedEnvironmentKeys: ["CI_TOKEN"] });
    const grant = issueGrant(f.grantStore, request);
    const runner = new TrustedProcessRunner({
      ...f.dependencies,
      resolveEnvironment: async () => ({ CI_TOKEN: "must-not-enter-child" })
    });
    await assert.rejects(() => runner.run({
      request, policy
    }), /blocked by host policy/);
    assert.equal(f.grantStore.pendingCount, 1);
  } finally { await f.cleanup(); }
});

test("propagates AbortSignal cancellation and terminates the child", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const request = makeRequest(f.root, ["-e", "setTimeout(() => {}, 5000)"]);
    const grant = issueGrant(f.grantStore, request);
    const controller = new AbortController();
    const runner = new TrustedProcessRunner({
      ...f.dependencies,
      terminateProcessTree: async child => { child.kill("SIGKILL"); }
    });
    const pending = runner.run({
      request, policy: makePolicy(), signal: controller.signal
    });
    setTimeout(() => controller.abort(), 50);
    const receipt = await pending;
    assert.equal(receipt.outcome, "cancelled");
  } finally { await f.cleanup(); }
});

test("revalidates workspace identity and adapter catalog after approval", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const workspaceRequest = makeRequest(f.root);
    const workspaceGrant = issueGrant(f.grantStore, workspaceRequest);
    const wrongWorkspace = new TrustedProcessRunner({
      ...f.dependencies,
      validateWorkspaceIdentity: async () => false
    });
    await assert.rejects(() => wrongWorkspace.run({
      request: workspaceRequest, policy: makePolicy()
    }), /Workspace identity changed/);
    assert.equal(f.grantStore.pendingCount, 1);

    f.grantStore.revokeAll();
    const adapterRequest = makeRequest(f.root);
    issueGrant(f.grantStore, adapterRequest);
    const staleAdapter = new TrustedProcessRunner({
      ...f.dependencies,
      validateAdapter: async () => false
    });
    await assert.rejects(() => staleAdapter.run({
      request: adapterRequest, policy: makePolicy()
    }), /adapter catalog changed/);
    assert.equal(f.grantStore.pendingCount, 1);
    assert.ok(workspaceGrant.grantId);
  } finally { await f.cleanup(); }
});

test("passes only requested allowlisted host environment keys", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const request = makeRequest(f.root, ["-e", "process.stdout.write((process.env.CI || 'missing') + ':' + (process.env.HOME || 'absent'))"]);
    request.invocation.environmentKeys = ["CI"];
    const grant = issueGrant(f.grantStore, request);
    const runner = new TrustedProcessRunner({
      ...f.dependencies,
      resolveEnvironment: async keys => {
        assert.deepEqual(keys, ["CI"]);
        return { CI: "enabled" };
      }
    });
    const receipt = await runner.run({
      request, policy: makePolicy({ allowedEnvironmentKeys: ["CI"] })
    });
    assert.equal(receipt.outcome, "succeeded");
    assert.equal(receipt.stdout.redactedPreview, "enabled:absent");
    assert.ok(grant.grantId);
  } finally { await f.cleanup(); }
});

test("rejects oversized or malformed host environment values", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const request = makeRequest(f.root);
    request.invocation.environmentKeys = ["CI"];
    issueGrant(f.grantStore, request);
    const runner = new TrustedProcessRunner({
      ...f.dependencies,
      resolveEnvironment: async () => ({ CI: "x".repeat(32_769) })
    });
    await assert.rejects(() => runner.run({
      request, policy: makePolicy({ allowedEnvironmentKeys: ["CI"] })
    }), /environment resolver/);
    assert.equal(f.grantStore.pendingCount, 1);
  } finally { await f.cleanup(); }
});

test("blocks code-injection environment keys even if policy allowlists them", async () => {
  const f = await fixture();
  try {
    const { TrustedProcessRunner } = await runnerModule;
    const request = makeRequest(f.root);
    request.invocation.environmentKeys = ["NODE_OPTIONS"];
    issueGrant(f.grantStore, request);
    const runner = new TrustedProcessRunner({
      ...f.dependencies,
      resolveEnvironment: async () => ({ NODE_OPTIONS: "--require ./evil.js" })
    });
    await assert.rejects(() => runner.run({
      request, policy: makePolicy({ allowedEnvironmentKeys: ["NODE_OPTIONS"] })
    }), /blocked by host policy/);
    assert.equal(f.grantStore.pendingCount, 1);
  } finally { await f.cleanup(); }
});
