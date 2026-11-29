const test = require("node:test");
const assert = require("node:assert/strict");
const {
  canonicalizeExecutionValue,
  createExecutionRequestDigest,
  HostApprovalGrantStore,
  isForbiddenExecutionEnvironmentKey
} = require("../out/executionAuthorization.js");

const digest = "a".repeat(64);
const makeRequest = () => ({
  protocolVersion: "1",
  requestId: "req-authorization-001",
  createdAt: "2026-11-29T18:00:00Z",
  workspace: { canonicalUri: "file:///workspace", identityDigest: digest },
  source: {
    format: "universal-workflow-graph",
    version: "1",
    documentDigest: digest,
    jobId: "build",
    stepId: "compile"
  },
  adapter: { id: "node-build", version: "1.0.0", catalogDigest: digest },
  invocation: {
    executableId: "node",
    args: ["--version"],
    workingDirectory: "/workspace",
    environmentKeys: []
  },
  action: ["tool-execution"],
  limits: {
    timeoutMs: 60_000,
    maxStdoutBytes: 65_536,
    maxStderrBytes: 65_536,
    maxProcesses: 1
  },
  policyRevision: "local-v1"
});

const approve = (request, store = new HostApprovalGrantStore(), options = {}) => {
  const requestDigest = createExecutionRequestDigest(request);
  return {
    store,
    grant: store.issueAfterExplicitApproval(request, {
      confirmed: true,
      source: "trusted-host-ui",
      requestDigest
    }, options)
  };
};

test("canonical JSON sorts object keys recursively and preserves array order", () => {
  assert.equal(
    canonicalizeExecutionValue({ z: 1, a: { y: true, b: "x" } }),
    canonicalizeExecutionValue({ a: { b: "x", y: true }, z: 1 })
  );
  assert.notEqual(
    canonicalizeExecutionValue(["first", "second"]),
    canonicalizeExecutionValue(["second", "first"])
  );
});

test("canonical JSON rejects cycles, sparse arrays, accessors and non-JSON objects", () => {
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => canonicalizeExecutionValue(cyclic), /circular/);
  const sparse = [];
  sparse.length = 1;
  assert.throws(() => canonicalizeExecutionValue(sparse), /sparse/);
  const accessor = {};
  Object.defineProperty(accessor, "secret", { enumerable: true, get: () => "value" });
  assert.throws(() => canonicalizeExecutionValue(accessor), /accessor/);
  assert.throws(() => canonicalizeExecutionValue(new Date()), /plain objects/);
  assert.throws(() => canonicalizeExecutionValue({ value: undefined }), /JSON-compatible/);
});

test("canonical JSON normalizes negative zero and rejects non-finite numbers", () => {
  assert.equal(canonicalizeExecutionValue(-0), "0");
  assert.throws(() => canonicalizeExecutionValue(Number.NaN), /non-finite/);
  assert.throws(() => canonicalizeExecutionValue(Number.POSITIVE_INFINITY), /non-finite/);
});

test("request digest is SHA-256 and independent of object property insertion order", () => {
  const request = makeRequest();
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
  assert.equal(createExecutionRequestDigest(request), createExecutionRequestDigest(reordered));
  assert.match(createExecutionRequestDigest(request), /^[a-f0-9]{64}$/);
});

test("request digest changes when security-relevant request fields change", () => {
  const request = makeRequest();
  const baseline = createExecutionRequestDigest(request);
  const mutations = [
    value => { value.invocation.args[0] = "--help"; },
    value => { value.invocation.workingDirectory = "/workspace/subdir"; },
    value => { value.invocation.environmentKeys = ["CI"]; },
    value => { value.adapter.version = "1.0.1"; },
    value => { value.adapter.catalogDigest = "b".repeat(64); },
    value => { value.workspace.identityDigest = "b".repeat(64); },
    value => { value.source.documentDigest = "b".repeat(64); },
    value => { value.policyRevision = "local-v2"; },
    value => { value.limits.timeoutMs += 1; }
  ];
  for (const mutate of mutations) {
    const changed = structuredClone(request);
    mutate(changed);
    assert.notEqual(createExecutionRequestDigest(changed), baseline);
  }
});

test("grant issuance requires an explicit trusted-host approval for the exact digest", () => {
  const request = makeRequest();
  const store = new HostApprovalGrantStore();
  const requestDigest = createExecutionRequestDigest(request);
  assert.throws(() => store.issueAfterExplicitApproval(request, {
    confirmed: false,
    source: "trusted-host-ui",
    requestDigest
  }), /explicit approval/);
  assert.throws(() => store.issueAfterExplicitApproval(request, {
    confirmed: true,
    source: "trusted-host-ui",
    requestDigest: "b".repeat(64)
  }), /does not match/);
  assert.equal(store.pendingCount, 0);
});

test("grant is bound to the request and can be consumed only once", () => {
  const request = makeRequest();
  const { store, grant } = approve(request);
  assert.equal(store.pendingCount, 1);
  const consumed = store.consume(grant.grantId, request);
  assert.equal(consumed.grantId, grant.grantId);
  assert.equal(store.pendingCount, 0);
  assert.equal(store.consume(grant.grantId, request), undefined);
});

test("tampered arguments invalidate and burn the pending grant", () => {
  const request = makeRequest();
  const { store, grant } = approve(request);
  const tampered = structuredClone(request);
  tampered.invocation.args.push("; whoami");
  assert.equal(store.consume(grant.grantId, tampered), undefined);
  assert.equal(store.pendingCount, 0);
  assert.equal(store.consume(grant.grantId, request), undefined);
});

test("workspace, adapter, policy and action changes invalidate a grant", () => {
  const mutations = [
    value => { value.workspace.identityDigest = "b".repeat(64); },
    value => { value.adapter.id = "other-adapter"; },
    value => { value.adapter.version = "2.0.0"; },
    value => { value.policyRevision = "local-v2"; },
    value => { value.action = ["read-only"]; }
  ];
  for (const mutate of mutations) {
    const request = makeRequest();
    const { store, grant } = approve(request);
    const changed = structuredClone(request);
    mutate(changed);
    assert.equal(store.consume(grant.grantId, changed), undefined);
    assert.equal(store.pendingCount, 0);
  }
});

test("expired grants are rejected and removed", () => {
  const request = makeRequest();
  const { store, grant } = approve(request, new HostApprovalGrantStore(), { now: 1_000, ttlMs: 500 });
  assert.equal(store.consume(grant.grantId, request, 1_500), undefined);
  assert.equal(store.pendingCount, 0);
});

test("grant lifetime is bounded to five minutes", () => {
  const request = makeRequest();
  const store = new HostApprovalGrantStore();
  const requestDigest = createExecutionRequestDigest(request);
  assert.throws(() => store.issueAfterExplicitApproval(request, {
    confirmed: true,
    source: "trusted-host-ui",
    requestDigest
  }, { ttlMs: 300_001 }), /between 1 ms and 5 minutes/);
});

test("grant expiry rejects timestamps that overflow the safe date range", () => {
  const request = makeRequest();
  const store = new HostApprovalGrantStore();
  const requestDigest = createExecutionRequestDigest(request);
  assert.throws(() => store.issueAfterExplicitApproval(request, {
    confirmed: true,
    source: "trusted-host-ui",
    requestDigest
  }, { now: Number.MAX_SAFE_INTEGER - 10, ttlMs: 60_000 }), /expiry must remain/);
  assert.equal(store.pendingCount, 0);
});

test("grant can be consumed only once under back-to-back competing attempts", () => {
  const request = makeRequest();
  const { store, grant } = approve(request);
  const first = store.consume(grant.grantId, request);
  const second = store.consume(grant.grantId, request);
  assert.ok(first);
  assert.equal(second, undefined);
  assert.equal(store.pendingCount, 0);
});

test("v1 grant store refuses elevated actions", () => {
  const request = makeRequest();
  request.action = ["network-access"];
  const store = new HostApprovalGrantStore();
  const requestDigest = createExecutionRequestDigest(request);
  assert.throws(() => store.issueAfterExplicitApproval(request, {
    confirmed: true,
    source: "trusted-host-ui",
    requestDigest
  }), /only read-only metadata and tool execution/);
});

test("revokeAll invalidates every pending grant", () => {
  const store = new HostApprovalGrantStore();
  const first = approve(makeRequest(), store).grant;
  const secondRequest = makeRequest();
  secondRequest.requestId = "req-authorization-002";
  const second = approve(secondRequest, store).grant;
  assert.equal(store.pendingCount, 2);
  store.revokeAll();
  assert.equal(store.pendingCount, 0);
  assert.equal(store.consume(first.grantId, makeRequest()), undefined);
  assert.equal(store.consume(second.grantId, secondRequest), undefined);
});

test("request-bound consumption keeps grant identifiers private and permits one use", () => {
  const request = makeRequest();
  const store = new HostApprovalGrantStore();
  const requestDigest = createExecutionRequestDigest(request);
  const grant = store.issueAfterExplicitApproval(request, {
    confirmed: true, source: "trusted-host-ui", requestDigest
  }, { now: 2_000, ttlMs: 5_000 });
  assert.equal(store.consumeForRequest(request, 2_001).grantId, grant.grantId);
  assert.equal(store.consumeForRequest(request, 2_002), undefined);
  assert.equal(store.pendingCount, 0);
});

test("duplicate pending grants for the same immutable request are refused", () => {
  const request = makeRequest();
  const store = new HostApprovalGrantStore();
  const requestDigest = createExecutionRequestDigest(request);
  const confirmation = { confirmed: true, source: "trusted-host-ui", requestDigest };
  store.issueAfterExplicitApproval(request, confirmation, { now: 3_000 });
  assert.throws(
    () => store.issueAfterExplicitApproval(request, confirmation, { now: 3_001 }),
    /already pending/
  );
  assert.equal(store.pendingCount, 1);
});

test("revokeForRequest removes only the matching pending grant", () => {
  const store = new HostApprovalGrantStore();
  const firstRequest = makeRequest();
  const secondRequest = makeRequest();
  secondRequest.requestId = "req-authorization-other";
  const issue = request => store.issueAfterExplicitApproval(request, {
    confirmed: true,
    source: "trusted-host-ui",
    requestDigest: createExecutionRequestDigest(request)
  });
  const first = issue(firstRequest);
  const second = issue(secondRequest);
  store.revokeForRequest(firstRequest);
  assert.equal(store.pendingCount, 1);
  assert.equal(store.consumeForRequest(firstRequest), undefined);
  assert.equal(store.consumeForRequest(secondRequest).grantId, second.grantId);
  assert.notEqual(first.grantId, second.grantId);
});

test("blocks environment keys that inject code or expose credentials", () => {
  for (const key of [
    "NODE_OPTIONS", "NODE_PATH", "LD_PRELOAD", "DYLD_INSERT_LIBRARIES",
    "PYTHONPATH", "JAVA_TOOL_OPTIONS", "MAVEN_OPTS", "GRADLE_OPTS",
    "GIT_SSH_COMMAND", "GIT_ASKPASS", "NPM_CONFIG_SCRIPT_SHELL",
    "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "__proto__", "constructor"
  ]) assert.equal(isForbiddenExecutionEnvironmentKey(key), true, key);
  for (const key of ["PATH", "HOME", "SystemRoot", "TEMP", "CI", "LANG"]) {
    assert.equal(isForbiddenExecutionEnvironmentKey(key), false, key);
  }
});
