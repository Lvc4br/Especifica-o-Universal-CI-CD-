const test = require("node:test");
const assert = require("node:assert/strict");
const { SnapshotExecutionApprovalBroker } = require("../out/snapshotExecutionApproval.js");
const { SnapshotExecutionCoordinator } = require("../out/snapshotExecutionCoordinator.js");
const { createExecutionRequestV2Digest } = require("../out/executionAuthorization.js");
const { WorkspaceSnapshotRegistry } = require("../out/workspaceSnapshotRegistry.js");
const digest = "a".repeat(64);
const snapshotId = "123e4567-e89b-42d3-a456-426614174000";
function request() {
  return {
    protocolVersion:"2",requestId:"req-002",createdAt:"2026-11-29T18:00:00Z",
    workspace:{canonicalUri:"file:///workspace",identityDigest:digest},
    source:{format:"universal-workflow-graph",version:"1",documentDigest:digest,jobId:"build",stepId:"compile"},
    adapter:{id:"node-build",version:"1.0.0",catalogDigest:digest},
    invocation:{executableId:"node",args:["--version"],workingDirectory:".",environmentKeys:[]},
    action:["tool-execution"],limits:{timeoutMs:60000,maxStdoutBytes:65536,maxStderrBytes:65536,maxProcesses:1},
    policyRevision:"local-v1",
    snapshot:{protocolVersion:"1",snapshotId,manifestDigest:"b".repeat(64),fileCount:1,totalBytes:2}
  };
}
function policy() {
  return {
    protocolVersion:"1",revision:"local-v1",defaultEffect:"deny",allowedAdapterIds:["node-build"],
    allowedActions:["tool-execution"],maxTimeoutMs:60000,maxStdoutBytes:65536,maxStderrBytes:65536,
    maxProcesses:1,allowNetwork:false,allowSecrets:false,allowWorkspaceWrites:false,
    allowedEnvironmentKeys:[],requireApprovalFor:["tool-execution"]
  };
}
function snapshot() {
  let cleaned = 0, verified = 0;
  return {
    directory:"/tmp/uci-snapshot-coordinator",
    manifest:{protocolVersion:"1",snapshotId,files:[{path:"package.json",size:2,sha256:"c".repeat(64)}],totalBytes:2,digest:"b".repeat(64)},
    async verify(){ verified += 1; },
    async cleanup(){ cleaned += 1; },
    counts(){ return {cleaned,verified}; }
  };
}
function capabilities(overrides={}) {
  return {
    isolation:"ephemeral",workspaceAccess:"read-only",networkAccess:"disabled",
    secretAccess:"disabled",hostFilesystemAccess:"disabled",timeoutEnforced:true,
    outputCapsEnforced:true,cleanupGuaranteed:true,maxProcesses:2,...overrides
  };
}
function receipt(requestValue, grantId, overrides={}) {
  return {
    receiptVersion:"1",receiptId:"receipt-001",
    requestDigest:require("../out/executionAuthorization.js").createExecutionRequestV2Digest(requestValue),
    workspaceIdentityDigest:requestValue.workspace.identityDigest,
    adapterId:requestValue.adapter.id,adapterVersion:requestValue.adapter.version,
    policyRevision:requestValue.policyRevision,grantId,
    startedAt:"2026-11-29T18:00:01Z",completedAt:"2026-11-29T18:00:02Z",
    outcome:"succeeded",exitCode:0,stdout:{bytes:0,truncated:false},stderr:{bytes:0,truncated:false},
    warnings:[],host:{platform:"linux",appVersion:"0.9.2"},...overrides
  };
}
async function prepared() {
  const value=request(), rules=policy(), snap=snapshot();
  const registry=new WorkspaceSnapshotRegistry();
  await registry.register(snap,{
    workspaceIdentityDigest:value.workspace.identityDigest,adapterId:value.adapter.id,
    adapterVersion:value.adapter.version,catalogDigest:value.adapter.catalogDigest
  });
  const broker=new SnapshotExecutionApprovalBroker({
    prompt:async()=>true,createGrantId:()=>"grant-v2-001",
    now:()=>new Date("2026-11-29T18:00:00Z")
  });
  const approval=await broker.requestApproval(value,rules);
  const grantId=approval.grant.grantId;
  registry.approve(snapshotId,createExecutionRequestV2Digest(value),grantId);
  return {value,rules,snap,registry,broker,grantId};
}

test("acquires, verifies, and cleans the exact approved snapshot lease", async () => {
  const state=await prepared();
  let providerInput;
  const coordinator=new SnapshotExecutionCoordinator(state.broker,state.registry,{
    capabilities:capabilities(),
    async execute(input) {
      providerInput=input;
      await input.snapshot.verify();
      return receipt(state.value,input.grantId);
    }
  });
  const result=await coordinator.executeApproved(state.value,state.rules,state.grantId);
  assert.equal(result.status,"completed");
  assert.equal(providerInput.snapshot.directory,state.snap.directory);
  assert.equal(Object.isFrozen(providerInput.request),true);
  assert.equal(Object.isFrozen(providerInput.request.snapshot),true);
  assert.equal(state.snap.counts().cleaned,1);
  assert.ok(state.snap.counts().verified>=4);
  assert.equal(state.registry.size,0);
});

test("blocks a provider that can read workspace files before consuming approval", async () => {
  const state=await prepared();
  let called=false;
  const coordinator=new SnapshotExecutionCoordinator(state.broker,state.registry,{
    capabilities:capabilities({secretAccess:"workspace-files-readable"}),
    async execute(){called=true;throw new Error("must not execute");}
  });
  const result=await coordinator.executeApproved(state.value,state.rules,state.grantId);
  assert.deepEqual(result,{status:"blocked",reason:"provider-workspace-files-may-expose-secrets"});
  assert.equal(called,false);
  assert.equal(state.broker.pendingCount,1);
  assert.equal(state.snap.counts().cleaned,0);
});

test("cleans the lease when provider execution or receipt binding fails", async () => {
  const first=await prepared();
  const failedProvider=new SnapshotExecutionCoordinator(first.broker,first.registry,{
    capabilities:capabilities(),async execute(){throw new Error("docker failed");}
  });
  await assert.rejects(()=>failedProvider.executeApproved(first.value,first.rules,first.grantId),/docker failed/);
  assert.equal(first.snap.counts().cleaned,1);

  const second=await prepared();
  const badReceipt=new SnapshotExecutionCoordinator(second.broker,second.registry,{
    capabilities:capabilities(),
    async execute(input){return receipt(second.value,input.grantId,{requestDigest:"f".repeat(64)});}
  });
  await assert.rejects(()=>badReceipt.executeApproved(second.value,second.rules,second.grantId),/does not match/);
  assert.equal(second.snap.counts().cleaned,1);
});
