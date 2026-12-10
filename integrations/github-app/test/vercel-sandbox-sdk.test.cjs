const test = require("node:test");
const assert = require("node:assert/strict");
const { createVercelSandboxSdkAdapter } = require("../dist/vercel-sandbox-sdk.js");

function fakeSandbox(overrides = {}) {
  const calls = [];
  const sandbox = {
    name: "uci-job-123",
    persistent: false,
    async writeFiles(files, options) { calls.push(["writeFiles", files, options]); },
    async runCommand(options) {
      calls.push(["runCommand", options]);
      return {
        exitCode: 7,
        async stdout() { return "stdout"; },
        async stderr() { return "stderr"; }
      };
    },
    async stop() { calls.push(["stop"]); },
    async delete(options) { calls.push(["delete", options]); },
    ...overrides
  };
  return { sandbox, calls };
}

test("binds the real Sandbox.create API and enforces disposable session settings", async () => {
  const { sandbox, calls } = fakeSandbox();
  const createCalls = [];
  const adapter = createVercelSandboxSdkAdapter({
    async create(options) { createCalls.push(options); return sandbox; }
  });
  const controller = new AbortController();
  const handle = await adapter.create({
    image: "registry.example/runner@sha256:" + "a".repeat(64),
    timeout: 60_000,
    persistent: false,
    networkPolicy: "deny-all",
    resources: { vcpus: 1 },
    signal: controller.signal
  });

  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].persistent, false);
  assert.equal(createCalls[0].networkPolicy, "deny-all");
  assert.equal(createCalls[0].signal, controller.signal);
  assert.equal(handle.name, "uci-job-123");
  assert.equal(handle.sandboxId, "uci-job-123");
  await handle.writeFiles([{ path: "/workspace/a.txt", content: Buffer.from("a") }]);
  const command = await handle.runCommand("npm", ["test"], {
    cwd: "/workspace",
    timeoutMs: 5_000,
    signal: controller.signal
  });
  assert.equal(command.exitCode, 7);
  assert.equal(await command.stdout(), "stdout");
  assert.equal(await command.stderr(), "stderr");
  assert.deepEqual(calls.find(call => call[0] === "runCommand")[1], {
    cmd: "npm",
    args: ["test"],
    cwd: "/workspace",
    timeoutMs: 5_000,
    signal: controller.signal
  });
  await handle.stop();
  assert.deepEqual(calls.filter(call => call[0] === "delete"), [["delete", { deleteOrphanSnapshots: true }]]);
});

test("rejects persistent or incompatible SDK sessions", async () => {
  const persistent = fakeSandbox({ persistent: true });
  const adapter = createVercelSandboxSdkAdapter({
    async create() { return persistent.sandbox; }
  });
  await assert.rejects(() => adapter.create({
    image: "registry.example/runner@sha256:" + "a".repeat(64),
    timeout: 60_000,
    persistent: false,
    networkPolicy: "deny-all",
    resources: { vcpus: 1 }
  }), /incompatible or persistent/);
  assert.deepEqual(persistent.calls.filter(call => call[0] === "delete"), [["delete", { deleteOrphanSnapshots: true }]]);
});

test("rejects an invalid Sandbox API at construction", () => {
  assert.throws(() => createVercelSandboxSdkAdapter({}), /Sandbox API with create/);
});

test("surfaces sandbox deletion failures so the supervisor can retry cleanup", async () => {
  const broken = fakeSandbox({
    async delete() { throw new Error("delete API unavailable"); }
  });
  const adapter = createVercelSandboxSdkAdapter({
    async create() { return broken.sandbox; }
  });
  const handle = await adapter.create({
    image: "registry.example/runner@sha256:" + "a".repeat(64),
    timeout: 60_000,
    persistent: false,
    networkPolicy: "deny-all",
    resources: { vcpus: 1 }
  });
  await assert.rejects(() => handle.stop(), /delete API unavailable/);
});
