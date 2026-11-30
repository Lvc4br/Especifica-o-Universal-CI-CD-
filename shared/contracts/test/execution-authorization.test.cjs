const test = require("node:test");
const assert = require("node:assert/strict");
const auth = require("../dist/execution-authorization.js");
const digest = "a".repeat(64);
const request = {
  protocolVersion:"1", requestId:"req-001", createdAt:"2026-11-29T18:00:00Z",
  workspace:{canonicalUri:"file:///workspace",identityDigest:digest,snapshotDigest:digest},
  source:{format:"universal-workflow-graph",version:"1",documentDigest:digest,jobId:"build",stepId:"compile"},
  adapter:{id:"node-build",version:"1.0.0",catalogDigest:digest},
  invocation:{executableId:"node",args:["--version"],workingDirectory:"/workspace",environmentKeys:[]},
  action:["tool-execution"],limits:{timeoutMs:60000,maxStdoutBytes:65536,maxStderrBytes:65536,maxProcesses:1},policyRevision:"local-v1"
};
const policy = {
  protocolVersion:"1",revision:"local-v1",defaultEffect:"deny",allowedAdapterIds:["node-build"],allowedActions:["tool-execution"],
  maxTimeoutMs:60000,maxStdoutBytes:65536,maxStderrBytes:65536,maxProcesses:1,
  allowNetwork:false,allowSecrets:false,allowWorkspaceWrites:false,allowedEnvironmentKeys:[],requireApprovalFor:["tool-execution"]
};
const grant = {
  grantId:"grant-001",protocolVersion:"1",requestDigest:digest,workspaceIdentityDigest:digest,workspaceSnapshotDigest:digest,adapterId:"node-build",adapterVersion:"1.0.0",
  action:["tool-execution"],policyRevision:"local-v1",approvedAt:"2026-11-29T18:00:00Z",expiresAt:"2026-11-29T18:01:00Z",usage:"single",issuer:"trusted-host"
};
const receipt = {
  receiptVersion:"1",receiptId:"receipt-001",requestDigest:digest,workspaceIdentityDigest:digest,workspaceSnapshotDigest:digest,adapterId:"node-build",adapterVersion:"1.0.0",
  policyRevision:"local-v1",grantId:"grant-001",startedAt:"2026-11-29T18:00:01Z",completedAt:"2026-11-29T18:00:02Z",outcome:"succeeded",
  exitCode:0,stdout:{bytes:10,redactedPreview:"ok",truncated:false},stderr:{bytes:0,truncated:false},warnings:[],host:{platform:"win32",appVersion:"0.9.2"}
};

test("accepts valid execution request",()=>assert.equal(auth.validateExecutionRequest(request).valid,true));
test("rejects raw executable paths and command strings as executable identity",()=>{
  for(const executableId of ["C:\\Windows\\System32\\cmd.exe","node && whoami"," "]) {
    const result=auth.validateExecutionRequest({...request,invocation:{...request.invocation,executableId}});
    assert.equal(result.valid,false);
  }
});
test("rejects request environment values (only key names are permitted)",()=>{
  const result=auth.validateExecutionRequest({...request,invocation:{...request.invocation,environmentKeys:["TOKEN=secret"]}});
  assert.equal(result.valid,false);
});
test("rejects invalid digests and excessive execution limits",()=>{
  assert.equal(auth.validateExecutionRequest({...request,workspace:{...request.workspace,identityDigest:"not-a-digest"}}).valid,false);
  assert.equal(auth.validateExecutionRequest({...request,limits:{...request.limits,timeoutMs:90000000}}).valid,false);
});
test("accepts default-deny local execution policy",()=>assert.equal(auth.validateExecutionPolicy(policy).valid,true));
test("rejects policy that enables network, secrets, writes or non-deny default",()=>{
  assert.equal(auth.validateExecutionPolicy({...policy,allowNetwork:true}).valid,false);
  assert.equal(auth.validateExecutionPolicy({...policy,allowSecrets:true}).valid,false);
  assert.equal(auth.validateExecutionPolicy({...policy,allowWorkspaceWrites:true}).valid,false);
  assert.equal(auth.validateExecutionPolicy({...policy,defaultEffect:"allow"}).valid,false);
  assert.equal(auth.validateExecutionPolicy({...policy,allowedActions:["tool-execution","network-access"]}).valid,false);
  assert.equal(auth.validateExecutionPolicy({...policy,allowedActions:["tool-execution","workspace-write"]}).valid,false);
});
test("accepts a trusted-host single-use approval grant",()=>assert.equal(auth.validateApprovalGrant(grant).valid,true));
test("rejects grants not issued by the trusted host or not single-use",()=>{
  assert.equal(auth.validateApprovalGrant({...grant,issuer:"workspace"}).valid,false);
  assert.equal(auth.validateApprovalGrant({...grant,usage:"unlimited"}).valid,false);
  assert.equal(auth.validateApprovalGrant({...grant,expiresAt:"2026-11-29T17:59:00Z"}).valid,false);
});
test("accepts bounded execution receipt with redacted output metadata",()=>assert.equal(auth.validateExecutionReceipt(receipt).valid,true));
test("rejects receipt with reversed timestamps, unbounded preview or unknown fields",()=>{
  assert.equal(auth.validateExecutionReceipt({...receipt,completedAt:"2026-11-29T17:59:00Z"}).valid,false);
  assert.equal(auth.validateExecutionReceipt({...receipt,stdout:{...receipt.stdout,redactedPreview:"x".repeat(2049)}}).valid,false);
  assert.equal(auth.validateExecutionReceipt({...receipt,rawEnvironment:{TOKEN:"secret"}}).valid,false);
});
test("rejects malformed roots for all protocol documents",()=>{
  assert.equal(auth.validateExecutionRequest(null).valid,false);
  assert.equal(auth.validateExecutionPolicy([]).valid,false);
  assert.equal(auth.validateApprovalGrant("grant").valid,false);
  assert.equal(auth.validateExecutionReceipt(undefined).valid,false);
});


const authorizationContext = {
  requestDigest: digest,
  currentWorkspaceIdentityDigest: digest,
  currentWorkspaceSnapshotDigest: digest,
  currentSourceDigest: digest,
  currentCatalogDigest: digest,
  currentPolicyRevision: "local-v1",
  now: "2026-11-29T18:00:30Z"
};

test("authorizes only an exact current request with a valid single-use trusted-host grant", () => {
  const result = auth.evaluateExecutionAuthorization(request, policy, grant, authorizationContext);
  assert.equal(result.authorized, true);
  assert.deepEqual(result.issues, []);
});

test("denies stale workspace, source, catalog and policy revisions", () => {
  for (const context of [
    { ...authorizationContext, currentWorkspaceIdentityDigest: "b".repeat(64) },
    { ...authorizationContext, currentWorkspaceSnapshotDigest: "b".repeat(64) },
    { ...authorizationContext, currentSourceDigest: "b".repeat(64) },
    { ...authorizationContext, currentCatalogDigest: "b".repeat(64) },
    { ...authorizationContext, currentPolicyRevision: "new-policy" }
  ]) {
    const result = auth.evaluateExecutionAuthorization(request, policy, grant, context);
    assert.equal(result.authorized, false);
    assert.ok(result.issues.length > 0);
  }
});

test("denies grants bound to another request, adapter, action or policy", () => {
  const changedDigest = { ...grant, requestDigest: "b".repeat(64) };
  assert.equal(auth.evaluateExecutionAuthorization(request, policy, changedDigest, authorizationContext).authorized, false);
  assert.equal(auth.evaluateExecutionAuthorization(request, policy, { ...grant, workspaceSnapshotDigest: "b".repeat(64) }, authorizationContext).authorized, false);
  assert.equal(auth.evaluateExecutionAuthorization(request, policy, { ...grant, adapterId: "other-adapter" }, authorizationContext).authorized, false);
  assert.equal(auth.evaluateExecutionAuthorization(request, policy, { ...grant, action: ["read-only"] }, authorizationContext).authorized, false);
  assert.equal(auth.evaluateExecutionAuthorization(request, policy, { ...grant, policyRevision: "other-policy" }, authorizationContext).authorized, false);
});

test("denies expired, future and overlong approval grants", () => {
  const expired = { ...grant, expiresAt: "2026-11-29T18:00:20Z" };
  const future = { ...grant, approvedAt: "2026-11-29T18:01:00Z", expiresAt: "2026-11-29T18:02:00Z" };
  const overlong = { ...grant, expiresAt: "2026-11-29T19:00:00Z" };
  for (const candidate of [expired, future, overlong]) {
    assert.equal(auth.evaluateExecutionAuthorization(request, policy, candidate, authorizationContext).authorized, false);
  }
});

test("denies requests exceeding policy limits or requesting disallowed environment keys", () => {
  const tooLong = { ...request, limits: { ...request.limits, timeoutMs: 60_001 } };
  assert.equal(auth.evaluateExecutionAuthorization(tooLong, policy, grant, authorizationContext).authorized, false);
  const envRequest = { ...request, invocation: { ...request.invocation, environmentKeys: ["TOKEN"] } };
  assert.equal(auth.evaluateExecutionAuthorization(envRequest, policy, grant, authorizationContext).authorized, false);
});

test("denies non-tool actions even when the request and grant are structurally valid", () => {
  const networkRequest = { ...request, action: ["network-access"] };
  const networkGrant = { ...grant, action: ["network-access"] };
  const result = auth.evaluateExecutionAuthorization(networkRequest, policy, networkGrant, authorizationContext);
  assert.equal(result.authorized, false);
  assert.ok(result.issues.some(issue => issue.code === "AUTH_ACTION_DENIED"));
});

test("fails closed when trusted current-state context is missing or malformed", () => {
  assert.equal(auth.evaluateExecutionAuthorization(request, policy, grant, undefined).authorized, false);
  assert.equal(auth.evaluateExecutionAuthorization(request, policy, grant, {
    ...authorizationContext, currentSourceDigest: "not-a-digest"
  }).authorized, false);
});

test("denies requests older than 24 hours and grants approved before request creation", () => {
  const staleRequest = { ...request, createdAt: "2026-11-28T17:59:00Z" };
  assert.equal(auth.evaluateExecutionAuthorization(staleRequest, policy, grant, authorizationContext).authorized, false);
  const earlyGrant = { ...grant, approvedAt: "2026-11-29T17:59:00Z", expiresAt: "2026-11-29T18:01:00Z" };
  assert.equal(auth.evaluateExecutionAuthorization(request, policy, earlyGrant, authorizationContext).authorized, false);
});

test("denies adapters not present in the active policy allowlist", () => {
  const result = auth.evaluateExecutionAuthorization(request, { ...policy, allowedAdapterIds: [] }, grant, authorizationContext);
  assert.equal(result.authorized, false);
  assert.ok(result.issues.some(issue => issue.code === "AUTH_ADAPTER_DENIED"));
});

test("canonicalizes validated execution requests independent of object key insertion order", () => {
  const { canonicalizeExecutionRequest } = require("../dist/execution-authorization.js");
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
  assert.equal(canonicalizeExecutionRequest(request), canonicalizeExecutionRequest(reordered));
  assert.throws(() => canonicalizeExecutionRequest({ ...request, requestId: "bad id" }), /invalid execution request/);
});
