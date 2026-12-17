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
    serverTimeAnchor: { serverNow: new Date().toISOString(), monotonicNow: performance.now() },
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
    heartbeatTransport: { async post() { return { status: "renewed", leaseExpiresAt: new Date(Date.now() + 120_000).toISOString(), serverNow: new Date().toISOString(), leaseGeneration: 3 }; } },
    consumeGrant: async () => true,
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
      return { passed: true };
    },
    finalize: async (_dispatched, outcome) => { finalized = outcome; controller.abort(); }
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

test("never finalizes a lease-lost job even when VM termination fails", async () => {
  const { runWorkerService } = await workerModule;
  const controller = new AbortController();
  let dispatches = 0;
  let finalized = false;
  let leaseLoss;
  let terminationError = false;
  const result = await runWorkerService(baseOptions({
    signal: controller.signal,
    heartbeatIntervalMs: 100,
    dispatcher: {
      async dispatchNext() {
        dispatches += 1;
        return dispatches === 1 ? job() : undefined;
      }
    },
    heartbeatTransport: {
      async post() { return { status: "stale" }; }
    },
    execute: async (_dispatched, signal) => new Promise(resolve => {
      if (signal.aborted) return resolve("aborted");
      signal.addEventListener("abort", () => resolve("aborted"), { once: true });
    }),
    terminate: async () => { throw new Error("VM termination failed"); },
    finalize: async () => { finalized = true; },
    onLeaseLost: (_dispatched, reason) => { leaseLoss = reason; },
    onError: (error, phase) => { if (error.message === "VM termination failed" && phase === "terminate") terminationError = true; },
    sleep: async () => controller.abort()
  }));
  assert.equal(leaseLoss, "stale");
  assert.equal(terminationError, true);
  assert.equal(finalized, false);
  assert.equal(result.leasesLost, 1);
  assert.equal(result.jobsFailed, 0);
});

test("never executes untrusted work when the durable grant is rejected", async () => {
  const { runWorkerService } = await workerModule;
  const controller = new AbortController();
  let executed = false;
  let finalized;
  const result = await runWorkerService(baseOptions({
    signal: controller.signal,
    consumeGrant: async dispatched => {
      assert.equal(dispatched.grantToken, "signed-grant-token");
      return false;
    },
    execute: async () => { executed = true; },
    finalize: async (_dispatched, outcome) => {
      finalized = outcome;
      controller.abort();
    }
  }));
  assert.equal(executed, false);
  assert.deepEqual(finalized, {
    status: "failure",
    error: { name: "Error", message: "Execution grant was rejected or already consumed" }
  });
  assert.equal(result.jobsFailed, 1);
});

test("terminates the active sandbox on external worker shutdown without finalizing", async () => {
  const { runWorkerService } = await workerModule;
  const controller = new AbortController();
  const terminated = [];
  let finalized = false;
  const abortTimer = setTimeout(() => controller.abort(), 10);
  const result = await runWorkerService(baseOptions({
    signal: controller.signal,
    execute: async (_dispatched, signal) => new Promise(resolve => {
      if (signal.aborted) return resolve("aborted");
      signal.addEventListener("abort", () => resolve("aborted"), { once: true });
    }),
    terminate: async reason => { terminated.push(reason); },
    finalize: async () => { finalized = true; }
  }));
  clearTimeout(abortTimer);
  assert.deepEqual(terminated, ["cancelled"]);
  assert.equal(finalized, false);
  assert.deepEqual(result, { status: "stopped", jobsCompleted: 0, jobsFailed: 0, leasesLost: 0 });
});

test("does not start untrusted execution when shutdown races with durable grant consumption", async () => {
  const { runWorkerService } = await workerModule;
  const controller = new AbortController();
  let markGrantStarted;
  const grantStarted = new Promise(resolve => { markGrantStarted = resolve; });
  let resolveGrant;
  const grantPending = new Promise(resolve => { resolveGrant = resolve; });
  let executed = false;
  let finalized = false;
  const terminated = [];

  const resultPromise = runWorkerService(baseOptions({
    signal: controller.signal,
    consumeGrant: async () => {
      markGrantStarted();
      return grantPending;
    },
    execute: async () => { executed = true; return "unsafe"; },
    terminate: async reason => { terminated.push(reason); },
    finalize: async () => { finalized = true; }
  }));

  await grantStarted;
  controller.abort();
  resolveGrant(true);
  const result = await resultPromise;
  // Let the continuation after the pending PostgreSQL grant consume settle.
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(executed, false);
  assert.equal(finalized, false);
  assert.deepEqual(terminated, ["cancelled"]);
  assert.deepEqual(result, { status: "stopped", jobsCompleted: 0, jobsFailed: 0, leasesLost: 0 });
});

test("continues controlled shutdown when the error-reporting callback throws", async () => {
  const { runWorkerService } = await workerModule;
  const controller = new AbortController();
  let reports = 0;
  const result = await runWorkerService(baseOptions({
    signal: controller.signal,
    dispatcher: { async dispatchNext() { throw new Error("database unavailable"); } },
    onError() { reports++; throw new Error("telemetry unavailable"); },
    sleep: async () => controller.abort()
  }));
  assert.equal(reports, 1);
  assert.deepEqual(result, { status: "stopped", jobsCompleted: 0, jobsFailed: 0, leasesLost: 0 });
});
