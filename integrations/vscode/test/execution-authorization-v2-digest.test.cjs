const test = require("node:test");
const assert = require("node:assert/strict");
const { createExecutionRequestV2Digest } = require("../out/executionAuthorization.js");
const digest = "a".repeat(64);
const request = {
  protocolVersion:"2", requestId:"req-002", createdAt:"2026-11-29T18:00:00Z",
  workspace:{canonicalUri:"file:///workspace",identityDigest:digest},
  source:{format:"universal-workflow-graph",version:"1",documentDigest:digest,jobId:"build",stepId:"compile"},
  adapter:{id:"node-build",version:"1.0.0",catalogDigest:digest},
  invocation:{executableId:"node",args:["--version"],workingDirectory:"/workspace",environmentKeys:[]},
  action:["tool-execution"],limits:{timeoutMs:60000,maxStdoutBytes:65536,maxStderrBytes:65536,maxProcesses:1},
  policyRevision:"local-v1",
  snapshot:{protocolVersion:"1",snapshotId:"123e4567-e89b-42d3-a456-426614174000",manifestDigest:"b".repeat(64),fileCount:2,totalBytes:4096}
};

test("V2 digest changes when snapshot identity or manifest changes", () => {
  const original = createExecutionRequestV2Digest(request);
  assert.notEqual(createExecutionRequestV2Digest({
    ...request, snapshot:{ ...request.snapshot, snapshotId:"123e4567-e89b-42d3-a456-426614174001" }
  }), original);
  assert.notEqual(createExecutionRequestV2Digest({
    ...request, snapshot:{ ...request.snapshot, manifestDigest:"c".repeat(64) }
  }), original);
  assert.notEqual(createExecutionRequestV2Digest({
    ...request, snapshot:{ ...request.snapshot, fileCount:3 }
  }), original);
});

test("V2 digest rejects malformed snapshot metadata", () => {
  assert.throws(() => createExecutionRequestV2Digest({
    ...request, snapshot:{ ...request.snapshot, snapshotId:"../escape" }
  }), /invalid V2/);
});
