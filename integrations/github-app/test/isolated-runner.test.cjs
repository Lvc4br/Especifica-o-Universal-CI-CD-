const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const { issueExecutionGrant, executionPolicyDigest } = require("../dist/execution-grant.js");
const { runIsolatedWorkerJob } = require("../dist/isolated-runner.js");

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const policy = { lint: { enabled: true } };
const policySha256 = executionPolicyDigest(policy);
const expected = {
  workerId: "runner-worker-1",
  jobId: "runner-job-1",
  repository: "acme/project",
  pullRequestNumber: 42,
  headSha: "a".repeat(40),
  leaseGeneration: 7,
  policySha256,
  allowedCapabilities: ["lint"]
};

function grant() {
  return issueExecutionGrant({
    ...expected,
    keyId: "test-key",
    privateKey,
    ttlSeconds: 300,
    now: () => Date.parse("2026-12-09T12:00:00.000Z")
  });
}

function options(provider, extra = {}) {
  return {
    grantToken: grant(),
    grantVerification: {
      resolvePublicKey: async keyId => keyId === "test-key" ? publicKey : undefined,
      now: () => Date.parse("2026-12-09T12:01:00.000Z")
    },
    expected,
    provider,
    resources: { timeoutSeconds: 10, memoryLimitMb: 512, cpuLimit: 1 },
    ...extra
  };
}

function handle(overrides = {}) {
  const calls = [];
  return {
    calls,
    wait: async () => ({
      exitCode: 0,
      startedAt: "2026-12-09T12:00:01.000Z",
      completedAt: "2026-12-09T12:00:02.000Z",
      executionId: "ephemeral-123",
      capabilityOutputs: []
    }),
    terminate: async reason => { calls.push(["terminate", reason]); },
    dispose: async () => { calls.push(["dispose"]); },
    ...overrides
  };
}

test("verifies grant and sends only scoped claims to provider, then disposes runner", async () => {
  const runner = handle();
  let request;
  const result = await runIsolatedWorkerJob(options({
    async start(value) { request = value; return runner; }
  }));
  assert.equal(result.status, "completed");
  assert.equal(result.result.exitCode, 0);
  assert.equal(request.headSha, expected.headSha);
  assert.deepEqual(request.allowedCapabilities, ["lint"]);
  assert.equal(Object.hasOwn(request, "grantToken"), false);
  assert.equal(Object.isFrozen(request), true);
  assert.deepEqual(runner.calls, [["dispose"]]);
});

test("rejects an invalid grant before provisioning any runner", async () => {
  let starts = 0;
  await assert.rejects(() => runIsolatedWorkerJob(options({
    async start() { starts++; return handle(); }
  }, { grantToken: "tampered.token" })), /Execution grant rejected/);
  assert.equal(starts, 0);
});

test("terminates and disposes the runner after external cancellation", async () => {
  const controller = new AbortController();
  const runner = handle({
    wait: () => new Promise(() => undefined)
  });
  const pending = runIsolatedWorkerJob(options({
    async start() { return runner; }
  }, { signal: controller.signal }));
  setTimeout(() => controller.abort(), 10);
  const result = await pending;
  assert.equal(result.status, "cancelled");
  assert.deepEqual(runner.calls, [["terminate", "cancelled"], ["dispose"]]);
});

test("enforces timeout and disposes the runner", async () => {
  const runner = handle({
    wait: () => new Promise(() => undefined)
  });
  const result = await runIsolatedWorkerJob(options({
    async start() { return runner; }
  }, { resources: { timeoutSeconds: 1, memoryLimitMb: 512, cpuLimit: 1 } }));
  assert.equal(result.status, "timed-out");
  assert.deepEqual(runner.calls, [["terminate", "timeout"], ["dispose"]]);
});

test("cancels a runner while provider provisioning is still pending", async () => {
  const controller = new AbortController();
  let starts = 0;
  const pending = runIsolatedWorkerJob(options({
    async start(_request, signal) {
      starts++;
      assert.equal(signal.aborted, false);
      return new Promise(() => undefined);
    }
  }, { signal: controller.signal }));
  setTimeout(() => controller.abort(), 10);
  const result = await pending;
  assert.equal(starts, 1);
  assert.equal(result.status, "cancelled");
});

test("preserves bounded capability output for a trusted host-side parser", async () => {
  const runner = handle({
    wait: async () => ({
      exitCode: 0,
      startedAt: "2026-12-09T12:00:01.000Z",
      completedAt: "2026-12-09T12:00:02.000Z",
      executionId: "ephemeral-output",
      capabilityOutputs: [
        { capability: "lint", exitCode: 0, stdout: '{"diagnostics":[]}', stderr: "" }
      ]
    })
  });
  const result = await runIsolatedWorkerJob(options({
    async start() { return runner; }
  }));
  assert.equal(result.status, "completed");
  assert.deepEqual(result.result.capabilityOutputs, [
    { capability: "lint", exitCode: 0, stdout: '{"diagnostics":[]}', stderr: "" }
  ]);
  assert.deepEqual(runner.calls, [["dispose"]]);
});


test("rejects capability output outside the signed allowlist", async () => {
  const runner = handle({
    wait: async () => ({
      exitCode: 0, startedAt: "2026-12-09T12:00:01.000Z",
      completedAt: "2026-12-09T12:00:02.000Z", executionId: "unauthorized-output",
      capabilityOutputs: [{ capability: "security", exitCode: 0, stdout: "{}", stderr: "" }]
    })
  });
  await assert.rejects(() => runIsolatedWorkerJob(options({
    async start() { return runner; }
  })), /unauthorized capability output/);
  assert.deepEqual(runner.calls, [["dispose"]]);
});

test("rejects duplicate capability outputs and malformed output records", async () => {
  for (const capabilityOutputs of [
    [
      { capability: "lint", exitCode: 0, stdout: "{}", stderr: "" },
      { capability: "lint", exitCode: 0, stdout: "{}", stderr: "" }
    ],
    [{ capability: "lint", exitCode: 0, stdout: "{}", stderr: "", trusted: true }],
    [{ capability: "lint", exitCode: 256, stdout: "{}", stderr: "" }]
  ]) {
    const runner = handle({
      wait: async () => ({
        exitCode: 0, startedAt: "2026-12-09T12:00:01.000Z",
        completedAt: "2026-12-09T12:00:02.000Z", executionId: "malformed-output",
        capabilityOutputs
      })
    });
    await assert.rejects(() => runIsolatedWorkerJob(options({
      async start() { return runner; }
    })), /capability output/);
    assert.deepEqual(runner.calls, [["dispose"]]);
  }
});

test("rejects capability output streams beyond the per-stream byte bound", async () => {
  const runner = handle({
    wait: async () => ({
      exitCode: 0, startedAt: "2026-12-09T12:00:01.000Z",
      completedAt: "2026-12-09T12:00:02.000Z", executionId: "oversized-output",
      capabilityOutputs: [{ capability: "lint", exitCode: 0, stdout: "x".repeat(8 * 1024 * 1024 + 1), stderr: "" }]
    })
  });
  await assert.rejects(() => runIsolatedWorkerJob(options({
    async start() { return runner; }
  })), /8 MiB limit/);
  assert.deepEqual(runner.calls, [["dispose"]]);
});


test("rejects a runner result that omits the capability output collection", async () => {
  const runner = handle({
    wait: async () => ({
      exitCode: 0,
      startedAt: "2026-12-09T12:00:01.000Z",
      completedAt: "2026-12-09T12:00:02.000Z",
      executionId: "missing-output-contract"
    })
  });
  await assert.rejects(() => runIsolatedWorkerJob(options({
    async start() { return runner; }
  })), /invalid capability output collection/);
  assert.deepEqual(runner.calls, [["dispose"]]);
});
