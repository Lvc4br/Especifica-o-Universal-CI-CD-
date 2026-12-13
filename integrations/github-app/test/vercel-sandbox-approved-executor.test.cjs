const test = require("node:test");
const assert = require("node:assert/strict");
const { createVercelSandboxApprovedExecutor } = require("../dist/vercel-sandbox-approved-executor.js");

function request(overrides = {}) {
  return {
    workerId: "worker-1",
    jobId: "job-1",
    repository: "acme/widgets",
    pullRequestNumber: 7,
    headSha: "a".repeat(40),
    leaseGeneration: 1,
    policySha256: "b".repeat(64),
    allowedCapabilities: ["lint", "test"],
    resources: { timeoutSeconds: 10, memoryLimitMb: 2048, cpuLimit: 1 },
    ...overrides
  };
}

function sandbox(exitCodes = [0, 0], outputs = ["", ""]) {
  const calls = [];
  let index = 0;
  return {
    calls,
    async runCommand(command, args, options) {
      calls.push({ command, args, options });
      const current = index++;
      return {
        exitCode: exitCodes[current] ?? 0,
        async stdout() { return outputs[current] ?? ""; },
        async stderr() { return ""; }
      };
    }
  };
}

test("runs only the fixed image-owned entrypoint with signed capabilities as arguments", async () => {
  const vm = sandbox();
  let clock = 1_000;
  const execute = createVercelSandboxApprovedExecutor({ now: () => clock += 100 });
  const signal = new AbortController().signal;
  const result = await execute({ sandbox: vm, request: request(), signal });

  assert.equal(vm.calls.length, 2);
  assert.deepEqual(vm.calls.map(call => call.command), [
    "/opt/uci/bin/uci-runner",
    "/opt/uci/bin/uci-runner"
  ]);
  assert.deepEqual(vm.calls.map(call => call.args), [
    ["execute", "-Capability", "lint", "-Workspace", "/vercel/sandbox/workspace", "-TimeoutMs", "9900", "-OutputFormat", "Json"],
    ["execute", "-Capability", "test", "-Workspace", "/vercel/sandbox/workspace", "-TimeoutMs", "9800", "-OutputFormat", "Json"]
  ]);
  assert.ok(vm.calls.every(call => call.options.cwd === "/vercel/sandbox/workspace"));
  assert.ok(vm.calls.every(call => call.options.timeoutMs > 0 && call.options.signal === signal));
  assert.equal(result.exitCode, 0);
  assert.equal(result.startedAt, "1970-01-01T00:00:01.100Z");
  assert.equal(result.completedAt, "1970-01-01T00:00:01.400Z");
  assert.deepEqual(result.capabilityOutputs, [
    { capability: "lint", exitCode: 0, stdout: "", stderr: "" },
    { capability: "test", exitCode: 0, stdout: "", stderr: "" }
  ]);
});

test("stops on the first failed capability and propagates its exit code", async () => {
  const vm = sandbox([0, 23, 0]);
  const execute = createVercelSandboxApprovedExecutor({ now: () => 10_000 });
  const result = await execute({ sandbox: vm, request: request({ allowedCapabilities: ["lint", "test", "build"] }), signal: new AbortController().signal });
  assert.equal(result.exitCode, 23);
  assert.equal(vm.calls.length, 2);
  assert.deepEqual(result.capabilityOutputs.map(item => [item.capability, item.exitCode]), [
    ["lint", 0], ["test", 23]
  ]);
});

test("rejects delivery, unknown and duplicate capabilities before running commands", async () => {
  for (const capabilities of [["delivery"], ["lint", "lint"], ["unknown"]]) {
    const vm = sandbox();
    const execute = createVercelSandboxApprovedExecutor();
    await assert.rejects(
      () => execute({ sandbox: vm, request: request({ allowedCapabilities: capabilities }), signal: new AbortController().signal }),
      /unsupported or duplicate capabilities/
    );
    assert.equal(vm.calls.length, 0);
  }
});

test("rejects runner executables located inside the untrusted workspace", () => {
  assert.throws(() => createVercelSandboxApprovedExecutor({
    runnerPath: "/vercel/sandbox/workspace/tools/runner"
  }), /outside the untrusted workspace/);
  assert.throws(() => createVercelSandboxApprovedExecutor({
    runnerPath: "/opt/uci/../workspace/runner"
  }), /canonical absolute POSIX path/);
  assert.throws(() => createVercelSandboxApprovedExecutor({
    runnerPath: "/tmp/runner"
  }), /trusted \/opt\/uci\/bin image directory/);
});

test("enforces remaining total execution time before each capability", async () => {
  const vm = sandbox();
  const times = [1_000, 2_000, 2_000];
  const execute = createVercelSandboxApprovedExecutor({ now: () => times.shift() });
  const result = await execute({
    sandbox: vm,
    request: request({ resources: { timeoutSeconds: 1, memoryLimitMb: 2048, cpuLimit: 1 } }),
    signal: new AbortController().signal
  });
  assert.equal(result.exitCode, 124);
  assert.equal(vm.calls.length, 0);
});

test("rejects output exceeding the configured per-capability bound", async () => {
  const vm = sandbox([0], ["x".repeat(20)]);
  const execute = createVercelSandboxApprovedExecutor({ maxOutputBytes: 10 });
  await assert.rejects(
    () => execute({ sandbox: vm, request: request({ allowedCapabilities: ["lint"] }), signal: new AbortController().signal }),
    /output exceeded/
  );
});

test("rejects an already-aborted signal before invoking the runner", async () => {
  const vm = sandbox();
  const controller = new AbortController();
  controller.abort();
  const execute = createVercelSandboxApprovedExecutor();
  await assert.rejects(
    () => execute({ sandbox: vm, request: request(), signal: controller.signal }),
    /cancelled/
  );
  assert.equal(vm.calls.length, 0);
});
