const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const builderModule = import("../out/trustedExecutionRequestBuilder.js");

const digest = "a".repeat(64);
function policy(overrides = {}) {
  return {
    protocolVersion: "1", revision: "policy-1", defaultEffect: "deny",
    allowedAdapterIds: ["node-test"], allowedActions: ["read-only", "tool-execution"],
    maxTimeoutMs: 120_000, maxStdoutBytes: 100_000, maxStderrBytes: 100_000,
    maxProcesses: 4, allowNetwork: false, allowSecrets: false,
    allowWorkspaceWrites: false, allowedEnvironmentKeys: ["CI"],
    requireApprovalFor: ["tool-execution"], ...overrides
  };
}
function graph(overrides = {}) {
  return {
    version: "1", name: "Example",
    jobs: {
      test: { timeoutSeconds: 30, steps: [{
        id: "test-step",
        run: { executable: "attacker-controlled", args: ["--dangerous"], env: { TOKEN: "never-copy" } }
      }] }
    },
    ...overrides
  };
}
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "uci-cicd-request-"));
  return { root, cleanup: () => fs.rm(root, { recursive: true, force: true }) };
}
function adapter(root, overrides = {}) {
  return {
    id: "node-test", version: "1.2.3", catalogDigest: digest,
    displayName: "Node test adapter",
    effectsKnown: true,
    knownSideEffects: ["Runs the Node test command"],
    mayRunProjectCode: true,
    async buildInvocation(step, workspaceRoot) {
      assert.equal(workspaceRoot, root);
      return { executableId: "node-runtime", args: ["--test", step.id], workingDirectory: root, environmentKeys: ["CI"] };
    },
    ...overrides
  };
}
function input(root, overrides = {}) {
  return {
    graph: graph(), jobId: "test", stepId: "test-step",
    canonicalWorkspaceUri: "file:///workspace", workspaceRoot: root,
    workspaceIdentityDigest: digest, policy: policy(), policyRevision: "policy-1",
    resolveAdapter: () => adapter(root),
    now: () => new Date("2026-11-29T12:00:00.000Z"),
    ...overrides
  };
}

test("builds a request from exactly one validated step and trusted adapter metadata", async () => {
  const f = await fixture();
  try {
    const { buildTrustedExecutionRequest } = await builderModule;
    const result = await buildTrustedExecutionRequest(input(f.root));
    assert.equal(result.request.invocation.executableId, "node-runtime");
    assert.deepEqual(result.request.invocation.args, ["--test", "test-step"]);
    assert.equal(result.request.invocation.workingDirectory, f.root);
    assert.deepEqual(result.request.invocation.environmentKeys, ["CI"]);
    assert.equal(result.request.action.includes("tool-execution"), true);
    assert.equal(result.request.limits.timeoutMs, 30_000);
    assert.match(result.requestDigest, /^[a-f0-9]{64}$/);
    assert.equal(JSON.stringify(result.request).includes("attacker-controlled"), false);
    assert.equal(JSON.stringify(result.request).includes("never-copy"), false);
    assert.equal(result.request.source.documentDigest.length, 64);
  } finally { await f.cleanup(); }
});

test("rejects invalid workflow graph and missing job or step", async () => {
  const f = await fixture();
  try {
    const { buildTrustedExecutionRequest } = await builderModule;
    await assert.rejects(() => buildTrustedExecutionRequest(input(f.root, { graph: { version: "2" } })), /Workflow Graph is invalid/);
    await assert.rejects(() => buildTrustedExecutionRequest(input(f.root, { jobId: "missing" })), /Selected job/);
    await assert.rejects(() => buildTrustedExecutionRequest(input(f.root, { stepId: "missing" })), /exactly one step/);
  } finally { await f.cleanup(); }
});

test("rejects duplicate step IDs anywhere in the graph", async () => {
  const f = await fixture();
  try {
    const duplicated = graph();
    duplicated.jobs.other = { steps: [{ id: "test-step", run: { executable: "evil", args: [] } }] };
    const { buildTrustedExecutionRequest } = await builderModule;
    await assert.rejects(() => buildTrustedExecutionRequest(input(f.root, { graph: duplicated })), /exactly one step/);
  } finally { await f.cleanup(); }
});

test("rejects adapter not allowed by policy and never trusts graph executable", async () => {
  const f = await fixture();
  try {
    const { buildTrustedExecutionRequest } = await builderModule;
    await assert.rejects(() => buildTrustedExecutionRequest(input(f.root, {
      resolveAdapter: () => adapter(f.root, { id: "unapproved" })
    })), /not allowed by host policy/);
  } finally { await f.cleanup(); }
});

test("rejects policy that enables network, secrets, writes or omits approval", async () => {
  const f = await fixture();
  try {
    const { buildTrustedExecutionRequest } = await builderModule;
    for (const change of [
      { allowNetwork: true }, { allowSecrets: true }, { allowWorkspaceWrites: true },
      { requireApprovalFor: [] }
    ]) {
      await assert.rejects(() => buildTrustedExecutionRequest(input(f.root, { policy: policy(change) })));
    }
  } finally { await f.cleanup(); }
});

test("rejects adapter environment keys outside policy", async () => {
  const f = await fixture();
  try {
    const { buildTrustedExecutionRequest } = await builderModule;
    await assert.rejects(() => buildTrustedExecutionRequest(input(f.root, {
      resolveAdapter: () => adapter(f.root, {
        async buildInvocation() { return { executableId: "node-runtime", args: [], workingDirectory: f.root, environmentKeys: ["AWS_SECRET_ACCESS_KEY"] }; }
      })
    })), /outside host policy/);
  } finally { await f.cleanup(); }
});

test("rejects working directories outside physical workspace, including symlinks", async () => {
  const f = await fixture();
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "uci-cicd-outside-"));
  try {
    const { buildTrustedExecutionRequest } = await builderModule;
    await assert.rejects(() => buildTrustedExecutionRequest(input(f.root, {
      resolveAdapter: () => adapter(f.root, {
        async buildInvocation() { return { executableId: "node-runtime", args: [], workingDirectory: outside, environmentKeys: [] }; }
      })
    })), /escapes the physical workspace/);
    const link = path.join(f.root, "linked-out");
    await fs.symlink(outside, link, "dir");
    await assert.rejects(() => buildTrustedExecutionRequest(input(f.root, {
      resolveAdapter: () => adapter(f.root, {
        async buildInvocation() { return { executableId: "node-runtime", args: [], workingDirectory: link, environmentKeys: [] }; }
      })
    })), /escapes the physical workspace/);
  } finally {
    await f.cleanup();
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test("caps timeout by host policy and rejects malformed trusted adapter output", async () => {
  const f = await fixture();
  try {
    const { buildTrustedExecutionRequest } = await builderModule;
    const result = await buildTrustedExecutionRequest(input(f.root, {
      policy: policy({ maxTimeoutMs: 5_000 })
    }));
    assert.equal(result.request.limits.timeoutMs, 5_000);
    await assert.rejects(() => buildTrustedExecutionRequest(input(f.root, {
      resolveAdapter: () => adapter(f.root, {
        async buildInvocation() { return { executableId: "node-runtime", args: ["\u0000"], workingDirectory: f.root, environmentKeys: [] }; }
      })
    })), /invalid invocation/);
  } finally { await f.cleanup(); }
});

test("rejects secret-like environment keys even if host policy lists them", async () => {
  const f = await fixture();
  try {
    const { buildTrustedExecutionRequest } = await builderModule;
    await assert.rejects(() => buildTrustedExecutionRequest(input(f.root, {
      policy: policy({ allowedEnvironmentKeys: ["CI_TOKEN"] }),
      resolveAdapter: () => adapter(f.root, {
        async buildInvocation() {
          return { executableId: "node-runtime", args: [], workingDirectory: f.root, environmentKeys: ["CI_TOKEN"] };
        }
      })
    })), /outside host policy/);
  } finally { await f.cleanup(); }
});

test("snapshots the graph before calling asynchronous trusted adapter code", async () => {
  const f = await fixture();
  try {
    const { buildTrustedExecutionRequest } = await builderModule;
    const candidate = graph();
    let release;
    const wait = new Promise(resolve => { release = resolve; });
    const pending = buildTrustedExecutionRequest(input(f.root, {
      graph: candidate,
      resolveAdapter: () => adapter(f.root, {
        async buildInvocation() {
          await wait;
          return { executableId: "node-runtime", args: [], workingDirectory: f.root, environmentKeys: [] };
        }
      })
    }));
    candidate.name = "mutated-after-validation";
    candidate.jobs.test.steps[0].id = "mutated-step";
    release();
    const result = await pending;
    assert.equal(result.request.source.stepId, "test-step");
    assert.notEqual(result.request.source.documentDigest, digest);
  } finally { await f.cleanup(); }
});

test("rejects runtime injection environment keys even when policy allowlists them", async () => {
  const f = await fixture();
  try {
    const { buildTrustedExecutionRequest } = await builderModule;
    await assert.rejects(() => buildTrustedExecutionRequest(input(f.root, {
      policy: policy({ allowedEnvironmentKeys: ["NODE_OPTIONS"] }),
      resolveAdapter: () => adapter(f.root, {
        async buildInvocation() {
          return { executableId: "node-runtime", args: [], workingDirectory: f.root, environmentKeys: ["NODE_OPTIONS"] };
        }
      })
    })), /outside host policy/);
  } finally { await f.cleanup(); }
});
