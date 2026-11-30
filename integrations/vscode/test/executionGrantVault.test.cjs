const test = require("node:test");
const assert = require("node:assert/strict");
const { issueExecutionApprovalGrant } = require("../out/executionApproval.js");
const vaultModule = import("../out/executionGrantVault.js");

const digest = "c".repeat(64);
const policy = {
  protocolVersion: "1", revision: "vault-policy-v1", defaultEffect: "deny",
  allowedAdapterIds: ["node-build"], allowedActions: ["tool-execution"],
  maxTimeoutMs: 60_000, maxStdoutBytes: 65_536, maxStderrBytes: 65_536,
  maxProcesses: 1, allowNetwork: false, allowSecrets: false,
  allowWorkspaceWrites: false, allowedEnvironmentKeys: [],
  requireApprovalFor: ["tool-execution"]
};
const request = {
  protocolVersion: "1", requestId: "vault-request-1", createdAt: "2026-11-29T20:00:00.000Z",
  workspace: { canonicalUri: "file:///workspace", identityDigest: digest, snapshotDigest: digest },
  source: { format: "universal-workflow-graph", version: "1", documentDigest: digest, jobId: "build", stepId: "compile" },
  adapter: { id: "node-build", version: "1.0", catalogDigest: digest },
  invocation: { executableId: "node", args: ["--version"], workingDirectory: "/workspace", environmentKeys: [] },
  action: ["tool-execution"],
  limits: { timeoutMs: 30_000, maxStdoutBytes: 65_536, maxStderrBytes: 65_536, maxProcesses: 1 },
  policyRevision: "vault-policy-v1"
};
const current = {
  currentWorkspaceIdentityDigest: digest,
  currentWorkspaceSnapshotDigest: digest,
  currentSourceDigest: digest,
  currentCatalogDigest: digest,
  currentPolicyRevision: "vault-policy-v1",
  now: "2026-11-29T20:00:30.000Z"
};

test("narrow vault API stores and consumes a grant exactly once after full revalidation", async () => {
  const vault = await vaultModule;
  vault.clearLocalExecutionGrants();
  const issued = await issueExecutionApprovalGrant(request, {
    confirm: async () => true,
    now: () => new Date("2026-11-29T20:00:00.000Z")
  });
  vault.storeLocalExecutionGrant(issued.grant);
  assert.equal(vault.getLocalExecutionGrantCount(), 1);
  assert.equal(vault.consumeLocalExecutionGrant(issued.grant.grantId, request, policy, current).grantId, issued.grant.grantId);
  assert.equal(vault.getLocalExecutionGrantCount(), 0);
  assert.equal(vault.consumeLocalExecutionGrant(issued.grant.grantId, request, policy, current), undefined);
});

test("vault API denies a grant when source, policy or workspace state is stale", async () => {
  const vault = await vaultModule;
  for (const altered of [
    { ...current, currentSourceDigest: "d".repeat(64) },
    { ...current, currentWorkspaceSnapshotDigest: "d".repeat(64) },
    { ...current, currentPolicyRevision: "new-policy" },
    { ...current, currentWorkspaceIdentityDigest: "d".repeat(64) }
  ]) {
    const issued = await issueExecutionApprovalGrant(request, {
      confirm: async () => true,
      now: () => new Date("2026-11-29T20:00:00.000Z")
    });
    vault.storeLocalExecutionGrant(issued.grant);
    assert.equal(vault.consumeLocalExecutionGrant(issued.grant.grantId, request, policy, altered), undefined);
  }
  assert.equal(vault.getLocalExecutionGrantCount(), 0);
});

test("extension shutdown clears all pending local grants", async () => {
  const vault = await vaultModule;
  const issued = await issueExecutionApprovalGrant(request, {
    confirm: async () => true,
    now: () => new Date("2026-11-29T20:00:00.000Z")
  });
  vault.storeLocalExecutionGrant(issued.grant);
  assert.equal(vault.getLocalExecutionGrantCount(), 1);
  vault.clearLocalExecutionGrants();
  assert.equal(vault.getLocalExecutionGrantCount(), 0);
});
