const test = require("node:test");
const assert = require("node:assert/strict");
const { SnapshotExecutionApprovalBroker } = require("../out/snapshotExecutionApproval.js");
const digest = "a".repeat(64);
const snapshotId = "123e4567-e89b-42d3-a456-426614174000";
function makeRequest() {
  return {
    protocolVersion:"2",requestId:"req-002",createdAt:"2026-11-29T18:00:00Z",
    workspace:{canonicalUri:"file:///workspace",identityDigest:digest},
    source:{format:"universal-workflow-graph",version:"1",documentDigest:digest,jobId:"build",stepId:"compile"},
    adapter:{id:"node-build",version:"1.0.0",catalogDigest:digest},
    invocation:{executableId:"node",args:["--version"],workingDirectory:"/workspace",environmentKeys:[]},
    action:["tool-execution"],limits:{timeoutMs:60000,maxStdoutBytes:65536,maxStderrBytes:65536,maxProcesses:1},
    policyRevision:"local-v1",
    snapshot:{protocolVersion:"1",snapshotId,manifestDigest:"b".repeat(64),fileCount:2,totalBytes:4096}
  };
}
function makePolicy() {
  return {
    protocolVersion:"1",revision:"local-v1",defaultEffect:"deny",allowedAdapterIds:["node-build"],
    allowedActions:["tool-execution"],maxTimeoutMs:60000,maxStdoutBytes:65536,maxStderrBytes:65536,
    maxProcesses:1,allowNetwork:false,allowSecrets:false,allowWorkspaceWrites:false,
    allowedEnvironmentKeys:[],requireApprovalFor:["tool-execution"]
  };
}

test("shows snapshot metadata and issues a V2 grant bound to the approved request", async () => {
  const request = makeRequest();
  let shown;
  const broker = new SnapshotExecutionApprovalBroker({
    prompt: async summary => { shown = summary; return true; },
    createGrantId: () => "grant-v2-001",
    now: () => new Date("2026-11-29T18:00:00Z")
  });
  const result = await broker.requestApproval(request, makePolicy());
  assert.equal(result.status, "approved");
  assert.equal(shown.snapshotId, snapshotId);
  assert.equal(shown.manifestDigest, "b".repeat(64));
  assert.equal(shown.fileCount, 2);
  assert.equal(result.grant.snapshotId, snapshotId);
  assert.equal(result.grant.manifestDigest, "b".repeat(64));
  assert.equal(broker.pendingCount, 1);
  assert.deepEqual(broker.consumeGrant(result.grant.grantId, request, makePolicy()), { authorized: true });
  assert.deepEqual(broker.consumeGrant(result.grant.grantId, request, makePolicy()), { authorized: false, reason: "missing" });
});

test("burns the V2 grant when snapshot identity or manifest changes", async () => {
  const request = makeRequest();
  const broker = new SnapshotExecutionApprovalBroker({
    prompt: async () => true, createGrantId: () => "grant-v2-002",
    now: () => new Date("2026-11-29T18:00:00Z")
  });
  const result = await broker.requestApproval(request, makePolicy());
  const changed = { ...request, snapshot:{ ...request.snapshot, manifestDigest:"c".repeat(64) } };
  assert.deepEqual(broker.consumeGrant(result.grant.grantId, changed, makePolicy()), {
    authorized:false,reason:"request-mismatch"
  });
  assert.equal(broker.pendingCount, 0);
});

test("does not approve a caller-owned request mutated while the modal is open", async () => {
  const request = makeRequest();
  const broker = new SnapshotExecutionApprovalBroker({
    prompt: async () => {
      request.snapshot.manifestDigest = "f".repeat(64);
      return true;
    },
    createGrantId: () => "grant-v2-003"
  });
  await assert.rejects(() => broker.requestApproval(request, makePolicy()), /changed while approval was pending/);
  assert.equal(broker.pendingCount, 0);
});

test("denial issues no grant and policy denial blocks before prompting", async () => {
  let prompts = 0;
  const broker = new SnapshotExecutionApprovalBroker({
    prompt: async () => { prompts += 1; return false; },
    createGrantId: () => "grant-v2-004"
  });
  const denied = await broker.requestApproval(makeRequest(), makePolicy());
  assert.deepEqual(denied, { status:"denied" });
  assert.equal(broker.pendingCount, 0);
  await assert.rejects(() => broker.requestApproval(makeRequest(), {
    ...makePolicy(), allowNetwork:true
  }), /Invalid V2 execution request or policy/);
  assert.equal(prompts, 1);
});
