const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const auth = require("../dist/execution-authorization.js");
const digest = "a".repeat(64);
const snapshotId = "123e4567-e89b-42d3-a456-426614174000";
const requestV2 = {
  protocolVersion:"2", requestId:"req-002", createdAt:"2026-11-29T18:00:00Z",
  workspace:{canonicalUri:"file:///workspace",identityDigest:digest},
  source:{format:"universal-workflow-graph",version:"1",documentDigest:digest,jobId:"build",stepId:"compile"},
  adapter:{id:"node-build",version:"1.0.0",catalogDigest:digest},
  invocation:{executableId:"node",args:["--version"],workingDirectory:"/workspace",environmentKeys:[]},
  action:["tool-execution"],limits:{timeoutMs:60000,maxStdoutBytes:65536,maxStderrBytes:65536,maxProcesses:1},
  policyRevision:"local-v1",
  snapshot:{protocolVersion:"1",snapshotId,manifestDigest:"b".repeat(64),fileCount:2,totalBytes:4096}
};
const grantV2 = {
  grantId:"grant-002",protocolVersion:"2",requestDigest:digest,workspaceIdentityDigest:digest,
  adapterId:"node-build",adapterVersion:"1.0.0",action:["tool-execution"],policyRevision:"local-v1",
  approvedAt:"2026-11-29T18:00:00Z",expiresAt:"2026-11-29T18:01:00Z",
  usage:"single",issuer:"trusted-host",snapshotId,manifestDigest:"b".repeat(64)
};

test("accepts a V2 request with a bounded opaque snapshot reference", () => {
  assert.equal(auth.validateExecutionRequestV2(requestV2).valid, true);
});

test("keeps V1 strict and backward compatible without accepting V2 fields", () => {
  const v1 = { ...requestV2, protocolVersion:"1" };
  assert.equal(auth.validateExecutionRequest(v1).valid, false);
  assert.equal(auth.validateExecutionRequest({ ...requestV2, protocolVersion:"1", snapshot:undefined }).valid, false);
});

test("rejects missing, malformed, or over-limit snapshot references", () => {
  assert.equal(auth.validateExecutionRequestV2({ ...requestV2, snapshot:undefined }).valid, false);
  assert.equal(auth.validateExecutionRequestV2({ ...requestV2, snapshot:{ ...requestV2.snapshot, snapshotId:"../../tmp" } }).valid, false);
  assert.equal(auth.validateExecutionRequestV2({ ...requestV2, snapshot:{ ...requestV2.snapshot, fileCount:2001 } }).valid, false);
  assert.equal(auth.validateExecutionRequestV2({ ...requestV2, snapshot:{ ...requestV2.snapshot, totalBytes:104857601 } }).valid, false);
  assert.equal(auth.validateExecutionRequestV2({ ...requestV2, snapshot:{ ...requestV2.snapshot, extra:"path" } }).valid, false);
  for (const workingDirectory of ["/workspace", "../escape", "src\\\\..\\\\secret", "C:/temp"]) {
    assert.equal(auth.validateExecutionRequestV2({
      ...requestV2, invocation:{ ...requestV2.invocation, workingDirectory }
    }).valid, false, workingDirectory);
  }
});

test("accepts V2 approval grants bound to the exact snapshot ID and manifest digest", () => {
  assert.equal(auth.validateApprovalGrantV2(grantV2).valid, true);
  assert.equal(auth.validateApprovalGrantV2({ ...grantV2, snapshotId:"invalid" }).valid, false);
  assert.equal(auth.validateApprovalGrantV2({ ...grantV2, manifestDigest:"not-a-digest" }).valid, false);
  assert.equal(auth.validateApprovalGrantV2({ ...grantV2, protocolVersion:"1" }).valid, false);
});

test("V1 and V2 JSON schemas remain separate and V2 requires snapshot metadata", () => {
  const root = path.resolve(__dirname, "..");
  const v1 = JSON.parse(fs.readFileSync(path.join(root, "execution-request.schema.json"), "utf8"));
  const v2 = JSON.parse(fs.readFileSync(path.join(root, "execution-request-v2.schema.json"), "utf8"));
  const grant1 = JSON.parse(fs.readFileSync(path.join(root, "approval-grant.schema.json"), "utf8"));
  const grant2 = JSON.parse(fs.readFileSync(path.join(root, "approval-grant-v2.schema.json"), "utf8"));
  assert.equal(v1.properties.protocolVersion.const, "1");
  assert.equal(grant1.properties.protocolVersion.const, "1");
  assert.equal(v2.properties.protocolVersion.const, "2");
  assert.equal(grant2.properties.protocolVersion.const, "2");
  assert.ok(v2.required.includes("snapshot"));
  assert.match(v2.properties.invocation.properties.workingDirectory.pattern, /\\\\/);
  assert.equal(new RegExp(v2.properties.invocation.properties.workingDirectory.pattern).test("src"), true);
  assert.equal(new RegExp(v2.properties.invocation.properties.workingDirectory.pattern).test("../escape"), false);
  assert.ok(grant2.required.includes("snapshotId"));
  assert.ok(grant2.required.includes("manifestDigest"));
});
