const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ExecutionCoordinator
} = require("../out/executionCoordinator.js");
const {
  ExecutionApprovalBroker,
  digestExecutionRequest
} = require("../out/executionApproval.js");

const digest = "a".repeat(64);
const request = {
  protocolVersion: "1", requestId: "req-001", createdAt: "2026-11-29T20:00:00Z",
  workspace: { canonicalUri: "file:///workspace", identityDigest: digest },
  source: { format: "universal-workflow-graph", version: "1", documentDigest: digest, jobId: "build", stepId: "compile" },
  adapter: { id: "node-build", version: "1.0.0", catalogDigest: digest },
  invocation: { executableId: "node-build", args: ["--version"], workingDirectory: "/workspace", environmentKeys: [] },
  action: ["tool-execution"],
  limits: { timeoutMs: 30_000, maxStdoutBytes: 65_536, maxStderrBytes: 65_536, maxProcesses: 1 },
  policyRevision: "policy-v1"
};
const policy = {
  protocolVersion: "1", revision: "policy-v1", defaultEffect: "deny",
  allowedAdapterIds: ["node-build"], allowedActions: ["tool-execution"],
  maxTimeoutMs: 60_000, maxStdoutBytes: 65_536, maxStderrBytes: 65_536, maxProcesses: 1,
  allowNetwork: false, allowSecrets: false, allowWorkspaceWrites: false,
  allowedEnvironmentKeys: [], requireApprovalFor: ["tool-execution"]
};
const capabilities = {
  isolation: "ephemeral",
  workspaceAccess: "copy-on-write",
  networkAccess: "disabled",
  secretAccess: "disabled",
  hostFilesystemAccess: "disabled",
  timeoutEnforced: true,
  outputCapsEnforced: true,
  cleanupGuaranteed: true,
  maxProcesses: 1
};
function receipt(grantId, overrides = {}) {
  return {
    receiptVersion: "1", receiptId: "receipt-001",
    requestDigest: digestExecutionRequest(request),
    workspaceIdentityDigest: digest,
    adapterId: "node-build", adapterVersion: "1.0.0",
    policyRevision: "policy-v1", grantId,
    startedAt: "2026-11-29T20:00:01Z", completedAt: "2026-11-29T20:00:02Z",
    outcome: "succeeded", exitCode: 0,
    stdout: { bytes: 10, redactedPreview: "ok", truncated: false },
    stderr: { bytes: 0, truncated: false },
    warnings: [], host: { platform: "linux", appVersion: "0.9.2" },
    ...overrides
  };
}
async function createApprovedBroker() {
  const broker = new ExecutionApprovalBroker({
    prompt: async () => true,
    createGrantId: () => "grant-001",
    now: () => new Date("2026-11-29T20:00:00Z")
  });
  const result = await broker.requestApproval(request, policy);
  assert.equal(result.status, "approved");
  return broker;
}
function provider(execute, caps = capabilities) {
  return { capabilities: caps, execute };
}

test("consumes one-time approval and accepts a correctly bound isolated receipt", async () => {
  const broker = await createApprovedBroker();
  const calls = [];
  const coordinator = new ExecutionCoordinator(broker, provider(async input => {
    calls.push(input);
    return receipt(input.grantId);
  }));
  const result = await coordinator.executeApproved(request, policy, "grant-001");
  assert.equal(result.status, "completed");
  assert.equal(result.receipt.outcome, "succeeded");
  assert.equal(calls.length, 1);
});

test("blocks providers without strict isolation capabilities before consuming approval", async () => {
  const broker = await createApprovedBroker();
  const coordinator = new ExecutionCoordinator(broker, provider(
    async () => { throw new Error("must not execute"); },
    { ...capabilities, networkAccess: "enabled" }
  ));
  assert.deepEqual(await coordinator.executeApproved(request, policy, "grant-001"), {
    status: "blocked", reason: "provider-network-must-be-disabled"
  });
  assert.equal(broker.consumeGrant("grant-001", request, policy).authorized, true);
});

test("blocks providers whose read-only workspace can expose credential files", async () => {
  const broker = await createApprovedBroker();
  const coordinator = new ExecutionCoordinator(broker, provider(
    async () => { throw new Error("must not execute"); },
    { ...capabilities, secretAccess: "workspace-files-readable" }
  ));
  assert.deepEqual(await coordinator.executeApproved(request, policy, "grant-001"), {
    status: "blocked", reason: "provider-workspace-files-may-expose-secrets"
  });
  assert.equal(broker.consumeGrant("grant-001", request, policy).authorized, true);
});

test("blocks when the one-time grant is missing or already consumed", async () => {
  const broker = await createApprovedBroker();
  const coordinator = new ExecutionCoordinator(broker, provider(async input => receipt(input.grantId)));
  assert.deepEqual(await coordinator.executeApproved(request, policy, "missing"), {
    status: "blocked", reason: "approval-missing"
  });
  assert.equal((await coordinator.executeApproved(request, policy, "grant-001")).status, "completed");
  assert.deepEqual(await coordinator.executeApproved(request, policy, "grant-001"), {
    status: "blocked", reason: "approval-missing"
  });
});

test("rejects receipt bound to another request or grant", async () => {
  const broker = await createApprovedBroker();
  const coordinator = new ExecutionCoordinator(broker, provider(async input =>
    receipt(input.grantId, { requestDigest: "b".repeat(64) })
  ));
  await assert.rejects(() => coordinator.executeApproved(request, policy, "grant-001"),
    /does not match the approved request/);
});

test("rejects receipts that exceed timeout or output caps", async () => {
  const brokerA = await createApprovedBroker();
  const coordinatorA = new ExecutionCoordinator(brokerA, provider(async input =>
    receipt(input.grantId, { completedAt: "2026-11-29T20:00:32Z" })
  ));
  await assert.rejects(() => coordinatorA.executeApproved(request, policy, "grant-001"),
    /timing limits/);

  const brokerB = await createApprovedBroker();
  const coordinatorB = new ExecutionCoordinator(brokerB, provider(async input =>
    receipt(input.grantId, { stdout: { bytes: 65_537, truncated: true } })
  ));
  await assert.rejects(() => coordinatorB.executeApproved(request, policy, "grant-001"),
    /output byte limits/);
});

test("provider errors propagate after the approval grant is consumed", async () => {
  const broker = await createApprovedBroker();
  const coordinator = new ExecutionCoordinator(broker, provider(async () => {
    throw new Error("sandbox unavailable");
  }));
  await assert.rejects(() => coordinator.executeApproved(request, policy, "grant-001"),
    /sandbox unavailable/);
  assert.equal(broker.consumeGrant("grant-001", request, policy).authorized, false);
});

test("blocks policy mismatches without calling the provider", async () => {
  const broker = await createApprovedBroker();
  let called = false;
  const coordinator = new ExecutionCoordinator(broker, provider(async input => {
    called = true;
    return receipt(input.grantId);
  }));
  assert.deepEqual(await coordinator.executeApproved(request, {
    ...policy, revision: "policy-v2"
  }, "grant-001"), { status: "blocked", reason: "policy-denied" });
  assert.equal(called, false);
});

test("accepts a provider with stricter read-only workspace access", async () => {
  const broker = await createApprovedBroker();
  const coordinator = new ExecutionCoordinator(broker, provider(
    async input => receipt(input.grantId),
    { ...capabilities, workspaceAccess: "read-only" }
  ));
  const result = await coordinator.executeApproved(request, policy, "grant-001");
  assert.equal(result.status, "completed");
});
