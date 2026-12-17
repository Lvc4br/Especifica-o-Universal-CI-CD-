const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createVsCodeExecutionApprovalPrompt,
  buildApprovalDetail
} = require("../out/vscodeExecutionApprovalPrompt.js");

const summary = {
  workspaceUri: "file:///workspace",
  adapterId: "node-build",
  adapterVersion: "1.0.0",
  executableId: "node-build",
  args: ["--version", "--test"],
  workingDirectory: "/workspace",
  actions: ["tool-execution"],
  timeoutMs: 30_000,
  policyRevision: "policy-v1"
};

test("shows a modal with the exact request summary and one-time approval option", async () => {
  let call;
  const prompt = createVsCodeExecutionApprovalPrompt({
    showWarningMessage: async (...args) => {
      call = args;
      return "Aprovar uma vez";
    }
  });
  assert.equal(await prompt(summary), true);
  assert.match(call[0], /a execução ainda não começou/i);
  assert.equal(call[1].modal, true);
  assert.match(call[1].detail, /node-build@1.0.0/);
  assert.match(call[1].detail, /--version/);
  assert.match(call[1].detail, /policy-v1/);
  assert.deepEqual(call.slice(2), ["Aprovar uma vez"]);
});

test("dismissal or any other selection denies the request", async () => {
  for (const selection of [undefined, "Cancelar", "Aprovar sempre"]) {
    const prompt = createVsCodeExecutionApprovalPrompt({
      showWarningMessage: async () => selection
    });
    assert.equal(await prompt(summary), false);
  }
});

test("approval details are bounded for large adapter arguments", () => {
  const detail = buildApprovalDetail({
    ...summary,
    args: Array.from({ length: 20 }, (_, index) => `argument-${index}-` + "x".repeat(400))
  });
  assert.ok(detail.length <= 4_000);
  assert.match(detail, /detalhes truncados/);
});

test("approval details disclose action and workspace scope without environment values", () => {
  const detail = buildApprovalDetail(summary);
  assert.match(detail, /Workspace: file:\/\/\/workspace/);
  assert.match(detail, /Ações solicitadas: tool-execution/);
  assert.match(detail, /Não concede autorização permanente/);
  assert.doesNotMatch(detail, /TOKEN=/);
});

test("prompt host failures propagate instead of granting approval", async () => {
  const prompt = createVsCodeExecutionApprovalPrompt({
    showWarningMessage: async () => { throw new Error("UI unavailable"); }
  });
  await assert.rejects(() => prompt(summary), /UI unavailable/);
});

test("approval detail includes pinned runtime and isolation boundaries", () => {
  const detail = buildApprovalDetail({
    workspaceUri: "file:///workspace",
    adapterId: "node-build",
    adapterVersion: "1.0.0",
    executableId: "node-build",
    args: ["--version"],
    workingDirectory: "/workspace",
    actions: ["tool-execution"],
    timeoutMs: 30_000,
    policyRevision: "policy-v1",
    runtimeImage: "ghcr.io/example/runner@sha256:" + "a".repeat(64),
    isolation: "Docker efêmero",
    workspaceAccess: "somente leitura",
    networkAccess: "desabilitada",
    secretAccess: "desabilitado",
    memoryLimitBytes: 512 * 1024 * 1024,
    cpuLimit: 1,
    tmpfsLimitBytes: 64 * 1024 * 1024,
    processLimit: 4
  });
  assert.ok(detail.includes("Imagem runtime: ghcr.io/example/runner@sha256:"));
  assert.ok(detail.includes("Rede: desabilitada"));
  assert.ok(detail.includes("Workspace: somente leitura"));
  assert.ok(detail.includes("processos=4"));
});
