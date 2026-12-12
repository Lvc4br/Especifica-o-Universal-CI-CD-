const test = require("node:test");
const assert = require("node:assert/strict");
const workerModule = import("../dist/worker-service.js");

function job(overrides = {}) {
  return {
    job: {
      id: "owner/repo:7:" + "a".repeat(40),
      repository: "owner/repo",
      pullRequestNumber: 7,
      headSha: "a".repeat(40),
      state: "running",
      createdAt: "2026-12-12T10:00:00.000Z",
      updatedAt: "2026-12-12T10:00:00.000Z",
      leaseOwner: "worker-a",
      leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(),
      leaseGeneration: 3,
      attemptCount: 1
    },
    grantToken: "signed-grant-token",
    grant: {},
    ...overrides
  };
}

function baseOptions(overrides = {}) {
  return {
    workerId: "worker-a",
    workerSecret: "w".repeat(48),
    dispatcher: { async dispatchNext() { return job(); } },
    heartbeatTransport: { async post() { return { status: "renewed", leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(), leaseGeneration: 3 }; } },
    execute: async () => ({ passed: true }),
    finalize: async () => {},
    signal: new AbortController().signal,
    ...overrides
  };
}

test("executes a dispatched job and persists successful terminal outcome", async () => {
  const { runWorkerService } = await workerModule;
  const controller = new AbortController();
  let finalized;
  const options = baseOptions({
    signal: controller.signal,
    execute: async (dispatched, signal) => {
      assert.equal(dispatched.grantToken, "signed-grant-token");
      assert.equal(signal.aborted, false);
      controller.abort();
      return { passed: true };
    },
    finalize: async (_dispatched, outcome) => { finalized = outcome; }
  });
  const result = await runWorkerService(options);
  assert.deepEqual(finalized, { status: "success", result: { passed: true } });
  assert.deepEqual(result, { status: "stopped", jobsCompleted: 1, jobsFailed: 0, leasesLost: 0 });
});

test("persists a bounded failure summary when execution throws", async () => {
  const { runWorkerService } = await workerModule;
  const controller = new AbortController();
  let finalized;
  const result = await runWorkerService(baseOptions({
    signal: controller.signal,
    execute: async () => { throw new Error("sandbox failed"); },
    finalize: async (_dispatched, outcome) => {
      finalized = outcome;
      controller.abort();
    }
  }));
  assert.deepEqual(finalized, {
    status: "failure",
    error: { name: "Error", message: "sandbox failed" }
  });
  assert.equal(result.jobsFailed, 1);
});

test("does not execute or finalize a job owned by another worker", async () => {
  const { runWorkerService } = await workerModule;
  const controller = new AbortController();
  let executed = false;
  let finalized = false;
  let errors = 0;
  const result = await runWorkerService(baseOptions({
    signal: controller.signal,
    dispatcher: { async dispatchNext() { return job({ job: { ...job().job, leaseOwner: "worker-b" } }); } },
    execute: async () => { executed = true; },
    finalize: async () => { finalized = true; },
    onError: (_error, phase) => { if (phase === "poll") errors += 1; },
    sleep: async () => controller.abort()
  }));
  assert.equal(executed, false);
  assert.equal(finalized, false);
  assert.equal(errors, 1);
  assert.equal(result.jobsCompleted, 0);
});

test("stops cleanly when no work is available and shutdown is requested", async () => {
  const { runWorkerService } = await workerModule;
  const controller = new AbortController();
  const result = await runWorkerService(baseOptions({
    signal: controller.signal,
    dispatcher: { async dispatchNext() { return undefined; } },
    sleep: async () => controller.abort()
  }));
  assert.deepEqual(result, { status: "stopped", jobsCompleted: 0, jobsFailed: 0, leasesLost: 0 });
});

test("rejects invalid worker identity and weak secret", async () => {
  const { runWorkerService } = await workerModule;
  await assert.rejects(
    () => runWorkerService(baseOptions({ workerId: "bad worker" })),
    /workerId is invalid/
  );
  await assert.rejects(
    () => runWorkerService(baseOptions({ workerSecret: "short" })),
    /at least 32 characters/
  );
});
