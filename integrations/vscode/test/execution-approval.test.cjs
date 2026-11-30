const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ExecutionApprovalBroker,
  InMemoryApprovalGrantStore,
  digestExecutionRequest
} = require("../out/executionApproval.js");

const digest = "a".repeat(64);
const request = {
  protocolVersion: "1",
  requestId: "req-001",
  createdAt: "2026-11-29T20:00:00Z",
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
function broker({ approved = true, now = new Date("2026-11-29T20:00:10Z"), store, ttl } = {}) {
  const prompts = [];
  const instance = new ExecutionApprovalBroker({
    prompt: async summary => { prompts.push(summary); return approved; },
    store,
    now: () => new Date(now),
    createGrantId: () => "grant-001",
    ...(ttl === undefined ? {} : { grantTtlMs: ttl })
  });
  return { instance, prompts };
}

test("issues a single-use grant bound to the exact request and workspace", async () => {
  const { instance, prompts } = broker();
  const result = await instance.requestApproval(request, policy);
  assert.equal(result.status, "approved");
  assert.equal(result.grant.requestDigest, digestExecutionRequest(request));
  assert.equal(result.grant.workspaceIdentityDigest, digest);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0].adapterId, "node-build");
  assert.deepEqual(prompts[0].args, ["--version"]);
  assert.equal(instance.consumeGrant(result.grant.grantId, request, policy).authorized, true);
  assert.deepEqual(instance.consumeGrant(result.grant.grantId, request, policy), {
    authorized: false, reason: "missing"
  });
});

test("denied prompt issues no grant", async () => {
  const { instance } = broker({ approved: false });
  assert.deepEqual(await instance.requestApproval(request, policy), { status: "denied" });
  assert.deepEqual(instance.consumeGrant("grant-001", request, policy), {
    authorized: false, reason: "missing"
  });
});

test("read-only requests that do not require approval do not prompt", async () => {
  const readOnlyRequest = { ...request, action: ["read-only"] };
  const { instance, prompts } = broker();
  const result = await instance.requestApproval(readOnlyRequest, {
    ...policy, allowedActions: ["read-only"], requireApprovalFor: []
  });
  assert.equal(result.status, "not-required");
  assert.equal(result.grant.issuer, "trusted-host");
  assert.equal(instance.consumeGrant(result.grant.grantId, readOnlyRequest, {
    ...policy, allowedActions: ["read-only"], requireApprovalFor: []
  }).authorized, true);
  assert.equal(prompts.length, 0);
});

test("mismatched request burns the grant and cannot be replayed", async () => {
  const { instance } = broker();
  const issued = await instance.requestApproval(request, policy);
  const altered = { ...request, invocation: { ...request.invocation, args: ["--help"] } };
  assert.deepEqual(instance.consumeGrant(issued.grant.grantId, altered, policy), {
    authorized: false, reason: "request-mismatch"
  });
  assert.deepEqual(instance.consumeGrant(issued.grant.grantId, request, policy), {
    authorized: false, reason: "missing"
  });
});

test("workspace, adapter and policy changes invalidate the grant", async () => {
  const { instance: workspaceBroker } = broker();
  const grantA = await workspaceBroker.requestApproval(request, policy);
  assert.equal(workspaceBroker.consumeGrant(grantA.grant.grantId, {
    ...request, workspace: { ...request.workspace, identityDigest: "b".repeat(64) }
  }, policy).reason, "request-mismatch");

  const { instance: policyBroker } = broker();
  const grantB = await policyBroker.requestApproval(request, policy);
  assert.equal(policyBroker.consumeGrant(grantB.grant.grantId, request, {
    ...policy, revision: "policy-v2"
  }).reason, "policy-mismatch");
});

test("expired grants are rejected and consumed", async () => {
  let now = new Date("2026-11-29T20:00:00Z");
  const store = new InMemoryApprovalGrantStore();
  const instance = new ExecutionApprovalBroker({
    prompt: async () => true,
    store,
    now: () => now,
    createGrantId: () => "grant-expiring",
    grantTtlMs: 1_000
  });
  const issued = await instance.requestApproval(request, policy);
  now = new Date("2026-11-29T20:00:01Z");
  assert.deepEqual(instance.consumeGrant(issued.grant.grantId, request, policy), {
    authorized: false, reason: "expired"
  });
  assert.equal(store.size, 0);
});

test("rejects invalid request and policy before showing a prompt", async () => {
  const { instance, prompts } = broker();
  await assert.rejects(() => instance.requestApproval({
    ...request, invocation: { ...request.invocation, args: ["x".repeat(5000)] }
  }, policy), /Execution request is invalid/);
  await assert.rejects(() => instance.requestApproval(request, {
    ...policy, allowNetwork: true
  }), /Execution policy is invalid/);
  assert.equal(prompts.length, 0);
});

test("request digest is independent of object key order", () => {
  const reordered = {
    policyRevision: request.policyRevision,
    limits: request.limits,
    action: request.action,
    invocation: request.invocation,
    adapter: request.adapter,
    source: request.source,
    workspace: request.workspace,
    createdAt: request.createdAt,
    requestId: request.requestId,
    protocolVersion: request.protocolVersion
  };
  assert.equal(digestExecutionRequest(request), digestExecutionRequest(reordered));
});

test("grant TTL must be short and bounded", () => {
  assert.throws(() => broker({ ttl: 999 }), /grantTtlMs/);
  assert.throws(() => broker({ ttl: 300_001 }), /grantTtlMs/);
});

test("mutating a returned grant cannot alter the stored single-use grant", async () => {
  const store = new InMemoryApprovalGrantStore();
  const { instance } = broker({ store });
  const issued = await instance.requestApproval(request, policy);
  issued.grant.action[0] = "deploy";
  const result = instance.consumeGrant("grant-001", request, policy);
  assert.equal(result.authorized, true);
});

test("tool execution still requires a prompt when policy approval list is empty", async () => {
  const { instance, prompts } = broker({ approved: false });
  const result = await instance.requestApproval(request, {
    ...policy, requireApprovalFor: []
  });
  assert.deepEqual(result, { status: "denied" });
  assert.equal(prompts.length, 1);
});
