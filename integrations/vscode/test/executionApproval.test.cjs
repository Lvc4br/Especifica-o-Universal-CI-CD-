const test = require("node:test");
const assert = require("node:assert/strict");
const approvalModule = import("../out/executionApproval.js");

const digest = "a".repeat(64);
const policy = {
  protocolVersion: "1",
  revision: "local-v1",
  defaultEffect: "deny",
  allowedAdapterIds: ["node-build"],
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
const currentState = {
  currentWorkspaceIdentityDigest: digest,
  currentWorkspaceSnapshotDigest: digest,
  currentSourceDigest: digest,
  currentCatalogDigest: digest,
  currentPolicyRevision: "local-v1",
  now: "2026-11-29T20:00:30.000Z"
};
const request = () => ({
  protocolVersion: "1",
  requestId: "req-approval-1",
  createdAt: "2026-11-29T20:00:00.000Z",
  workspace: { canonicalUri: "file:///workspace", identityDigest: digest, snapshotDigest: digest },
  source: {
    format: "universal-workflow-graph",
    version: "1",
    documentDigest: digest,
    jobId: "build",
    stepId: "compile"
  },
  adapter: { id: "node-build", version: "1.0", catalogDigest: digest },
  invocation: {
    executableId: "node",
    args: ["--version"],
    workingDirectory: "/workspace",
    environmentKeys: []
  },
  action: ["tool-execution"],
  limits: { timeoutMs: 30_000, maxStdoutBytes: 65_536, maxStderrBytes: 65_536, maxProcesses: 1 },
  policyRevision: "local-v1"
});

async function approvedGrant(req = request(), overrides = {}) {
  const { issueExecutionApprovalGrant } = await approvalModule;
  return issueExecutionApprovalGrant(req, {
    confirm: async () => true,
    now: () => new Date("2026-11-29T20:00:00.000Z"),
    ...overrides
  });
}

test("issues a short-lived grant only after explicit trusted-host confirmation", async () => {
  const { issueExecutionApprovalGrant } = await approvalModule;
  let summary;
  const result = await issueExecutionApprovalGrant(request(), {
    confirm: async value => { summary = value; return true; },
    now: () => new Date("2026-11-29T20:00:00.000Z")
  });
  assert.equal(result.approved, true);
  assert.equal(result.grant.issuer, "trusted-host");
  assert.equal(result.grant.usage, "single");
  assert.equal(result.grant.requestDigest, result.requestDigest);
  assert.equal(result.grant.workspaceIdentityDigest, digest);
  assert.equal(result.grant.workspaceSnapshotDigest, digest);
  assert.equal(summary.workspaceSnapshotDigest, digest);
  assert.equal(Date.parse(result.grant.expiresAt) - Date.parse(result.grant.approvedAt), 60_000);
  assert.equal(summary.executableId, "node");
  assert.deepEqual(summary.args, ["--version"]);
});

test("does not issue a grant when the user declines", async () => {
  const { issueExecutionApprovalGrant } = await approvalModule;
  const result = await issueExecutionApprovalGrant(request(), {
    confirm: async () => false,
    now: () => new Date("2026-11-29T20:00:00.000Z")
  });
  assert.equal(result.approved, false);
  assert.equal(result.grant, undefined);
});

test("rejects invalid requests, non-tool actions and unsafe TTL", async () => {
  const { issueExecutionApprovalGrant } = await approvalModule;
  await assert.rejects(issueExecutionApprovalGrant({ ...request(), requestId: "bad id" }, {
    confirm: async () => true
  }), /request is invalid/);
  await assert.rejects(issueExecutionApprovalGrant({ ...request(), action: ["read-only"] }, {
    confirm: async () => true
  }), /Only tool-execution/);
  for (const ttlMs of [0, 999, 300_001]) {
    await assert.rejects(issueExecutionApprovalGrant(request(), {
      confirm: async () => true, ttlMs
    }), /TTL/);
  }
});

test("vault consumes a grant exactly once and binds it to the exact request", async () => {
  const { InMemoryApprovalGrantVault } = await approvalModule;
  const issued = await approvedGrant();
  const vault = new InMemoryApprovalGrantVault();
  vault.store(issued.grant);
  assert.equal(vault.size, 1);
  assert.equal(vault.consume(issued.grant.grantId, request(), policy, currentState).grantId, issued.grant.grantId);
  assert.equal(vault.size, 0);
  assert.equal(vault.consume(issued.grant.grantId, request(), policy, currentState), undefined);
});

test("mismatched request consumes but never receives a grant", async () => {
  const { InMemoryApprovalGrantVault } = await approvalModule;
  const issued = await approvedGrant();
  const vault = new InMemoryApprovalGrantVault();
  vault.store(issued.grant);
  const changed = { ...request(), invocation: { ...request().invocation, args: ["whoami"] } };
  assert.equal(vault.consume(issued.grant.grantId, changed, policy, currentState), undefined);
  assert.equal(vault.size, 0);
});

test("expired and not-yet-approved grants cannot be consumed", async () => {
  const { InMemoryApprovalGrantVault } = await approvalModule;
  const issued = await approvedGrant();
  const expiredVault = new InMemoryApprovalGrantVault();
  expiredVault.store(issued.grant);
  assert.equal(expiredVault.consume(issued.grant.grantId, request(), policy, { ...currentState, now: "2026-11-29T20:02:00.000Z" }), undefined);

  const futureVault = new InMemoryApprovalGrantVault();
  futureVault.store(issued.grant);
  assert.equal(futureVault.consume(issued.grant.grantId, request(), policy, { ...currentState, now: "2026-11-29T19:59:00.000Z" }), undefined);
});

test("vault rejects duplicate IDs, over-capacity and invalid lifetime grants", async () => {
  const { InMemoryApprovalGrantVault } = await approvalModule;
  const issued = await approvedGrant();
  const vault = new InMemoryApprovalGrantVault(1);
  vault.store(issued.grant);
  assert.throws(() => vault.store(issued.grant), /already exists/);
  const second = await approvedGrant(request(), { now: () => new Date("2026-11-29T20:00:00.000Z") });
  assert.throws(() => vault.store({ ...second.grant, grantId: "another-grant", expiresAt: "2026-11-29T21:00:00.000Z" }), /lifetime/);
  assert.throws(() => new InMemoryApprovalGrantVault(0), /maxGrants/);
  vault.clear();
  assert.equal(vault.size, 0);
});

test("vault refuses to consume when the active policy or source digest changed", async () => {
  const { InMemoryApprovalGrantVault } = await approvalModule;
  const issued = await approvedGrant();
  const policyVault = new InMemoryApprovalGrantVault();
  policyVault.store(issued.grant);
  assert.equal(policyVault.consume(
    issued.grant.grantId, request(), { ...policy, revision: "changed" }, currentState
  ), undefined);

  const sourceVault = new InMemoryApprovalGrantVault();
  sourceVault.store(issued.grant);
  assert.equal(sourceVault.consume(
    issued.grant.grantId, request(), policy,
    { ...currentState, currentSourceDigest: "b".repeat(64) },
    { ...currentState, currentWorkspaceSnapshotDigest: "b".repeat(64) }
  ), undefined);
});
