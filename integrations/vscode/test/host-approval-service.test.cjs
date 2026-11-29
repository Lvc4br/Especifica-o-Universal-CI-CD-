const test = require("node:test");
const assert = require("node:assert/strict");
const { createHostApprovalService } = require("../out/hostApprovalService.js");

const digest = "a".repeat(64);
const makeRequest = () => ({
  protocolVersion: "1",
  requestId: "req-host-approval-001",
  createdAt: "2026-11-29T18:00:00Z",
  workspace: { canonicalUri: "file:///workspace", identityDigest: digest },
  source: { format: "universal-workflow-graph", version: "1", documentDigest: digest, jobId: "build", stepId: "compile" },
  adapter: { id: "node-build", version: "1.0.0", catalogDigest: digest },
  invocation: { executableId: "node", args: ["--version"], workingDirectory: "/workspace", environmentKeys: ["CI"] },
  action: ["tool-execution"],
  limits: { timeoutMs: 60000, maxStdoutBytes: 65536, maxStderrBytes: 65536, maxProcesses: 1 },
  policyRevision: "local-v1"
});
const makePolicy = () => ({
  protocolVersion: "1", revision: "local-v1", defaultEffect: "deny",
  allowedAdapterIds: ["node-build"], allowedActions: ["read-only", "tool-execution"],
  maxTimeoutMs: 120000, maxStdoutBytes: 131072, maxStderrBytes: 131072, maxProcesses: 2,
  allowNetwork: false, allowSecrets: false, allowWorkspaceWrites: false,
  allowedEnvironmentKeys: ["CI"], requireApprovalFor: ["tool-execution"]
});
const makeContext = () => ({
  workspaceIdentityDigest: digest, policyRevision: "local-v1",
  adapterId: "node-build", adapterVersion: "1.0.0", catalogDigest: digest
});
const makeCandidate = (request = makeRequest(), overrides = {}) => ({
  request, adapterDisplayName: "Node build adapter", effectsKnown: true,
  knownSideEffects: ["No workspace writes\nexpected"], mayRunProjectCode: false,
  ...overrides
});
const setup = ({ choice = "approve", onPrompt, policy = makePolicy(), context = makeContext() } = {}) => {
  let prompts = 0;
  const service = createHostApprovalService({
    getPolicy: () => policy,
    getCurrentContext: () => context,
    showModal: async preview => { prompts++; if (onPrompt) onPrompt(preview); return choice === "dismiss" ? undefined : choice; }
  });
  return { service, get prompts() { return prompts; }, policy, context };
};

test("blocks invalid requests before showing the modal", async () => {
  const h = setup();
  const request = makeRequest();
  request.invocation.args = [42];
  assert.deepEqual(await h.service.requestApproval(makeCandidate(request)), { status: "blocked" });
  assert.equal(h.prompts, 0);
});

test("blocks elevated actions before showing the modal", async () => {
  const h = setup();
  const request = makeRequest();
  request.action = ["network-access"];
  assert.deepEqual(await h.service.requestApproval(makeCandidate(request)), { status: "blocked" });
  assert.equal(h.prompts, 0);
});

test("blocks unknown effects before showing the modal", async () => {
  const h = setup();
  assert.deepEqual(await h.service.requestApproval(makeCandidate(makeRequest(), { effectsKnown: false })), { status: "blocked" });
  assert.equal(h.prompts, 0);
});

test("denial and modal dismissal issue no approval decision", async () => {
  for (const choice of ["deny", "dismiss"]) {
    const h = setup({ choice });
    const result = await h.service.requestApproval(makeCandidate());
    assert.equal(result.status, choice === "deny" ? "denied" : "cancelled");
    assert.equal(h.prompts, 1);
  }
});

test("approval preview is bounded, sanitized and contains environment names only", async () => {
  let preview;
  const h = setup({ onPrompt: value => { preview = value; } });
  const request = makeRequest();
  request.invocation.args = ["--label", "safe-value"];
  assert.deepEqual(await h.service.requestApproval(makeCandidate(request, {
    adapterDisplayName: "Node\u0000 adapter",
    mayRunProjectCode: true
  })), { status: "approved" });
  assert.equal(preview.adapter, "Node adapter");
  assert.equal(preview.args[1], JSON.stringify("safe-value"));
  assert.equal(preview.workingDirectory, JSON.stringify("/workspace"));
  assert.equal(preview.knownSideEffects[0], "No workspace writes expected");
  assert.deepEqual(preview.environmentKeys, ["CI"]);
  assert.match(preview.warning, /project-defined lifecycle hooks/);
  assert.equal(JSON.stringify(preview).includes("secret-value"), false);
});

test("workspace changes while the modal is open block approval", async () => {
  const h = setup({ onPrompt: () => { h.context.workspaceIdentityDigest = "b".repeat(64); } });
  assert.deepEqual(await h.service.requestApproval(makeCandidate()), { status: "blocked" });
});

test("policy revision changes while the modal is open block approval", async () => {
  const h = setup({ onPrompt: () => { h.policy.revision = "local-v2"; } });
  assert.deepEqual(await h.service.requestApproval(makeCandidate()), { status: "blocked" });
});

test("adapter catalog changes while the modal is open block approval", async () => {
  const h = setup({ onPrompt: () => { h.context.catalogDigest = "b".repeat(64); } });
  assert.deepEqual(await h.service.requestApproval(makeCandidate()), { status: "blocked" });
});

test("service exposes no grant or grant identifier and supports revocation", async () => {
  const h = setup();
  const result = await h.service.requestApproval(makeCandidate());
  assert.deepEqual(result, { status: "approved" });
  assert.deepEqual(Object.keys(h.service).sort(), ["requestApproval", "revokePending"]);
  assert.equal("grantId" in result, false);
  h.service.revokePending();
});

test("request mutation while the modal is open blocks approval", async () => {
  const request = makeRequest();
  const h = setup({ onPrompt: () => { request.invocation.args[0] = "--help"; } });
  assert.deepEqual(await h.service.requestApproval(makeCandidate(request)), { status: "blocked" });
});

test("policy content mutation without a revision bump blocks approval", async () => {
  const h = setup({ onPrompt: () => { h.policy.allowedAdapterIds = []; } });
  assert.deepEqual(await h.service.requestApproval(makeCandidate()), { status: "blocked" });
});


test("approval preview preserves exact argument and path strings", async () => {
  let preview;
  const h = setup({ onPrompt: value => { preview = value; } });
  const request = makeRequest();
  request.invocation.args = ["--label", "line one\\nline two", "  spaced  "];
  request.invocation.workingDirectory = "/workspace/folder with spaces";
  assert.deepEqual(await h.service.requestApproval(makeCandidate(request)), { status: "approved" });
  assert.deepEqual(preview.args, request.invocation.args.map(value => JSON.stringify(value)));
  assert.equal(preview.workingDirectory, JSON.stringify(request.invocation.workingDirectory));
});

test("blocks oversized exact invocation previews before prompting", async () => {
  const h = setup();
  const request = makeRequest();
  request.invocation.args = Array.from({ length: 9 }, () => "x".repeat(4096));
  assert.deepEqual(await h.service.requestApproval(makeCandidate(request)), { status: "blocked" });
  assert.equal(h.prompts, 0);
});

test("blocks secret-like environment names even if policy accidentally allowlists them", async () => {
  const request = makeRequest();
  request.invocation.environmentKeys = ["CI_TOKEN"];
  const policy = makePolicy();
  policy.allowedEnvironmentKeys = ["CI_TOKEN"];
  const h = setup({ policy });
  assert.deepEqual(await h.service.requestApproval(makeCandidate(request)), { status: "blocked" });
  assert.equal(h.prompts, 0);
});

test("blocks runtime code-injection environment keys even when allowlisted", async () => {
  const request = makeRequest();
  request.invocation.environmentKeys = ["NODE_OPTIONS"];
  const policy = makePolicy();
  policy.allowedEnvironmentKeys = ["NODE_OPTIONS"];
  const h = setup({ policy });
  assert.deepEqual(await h.service.requestApproval(makeCandidate(request)), { status: "blocked" });
  assert.equal(h.prompts, 0);
});
