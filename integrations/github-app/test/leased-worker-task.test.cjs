const test = require("node:test");
const assert = require("node:assert/strict");
const { runLeasedWorkerTask } = require("../dist/leased-worker-task.js");

const start = Date.parse("2026-12-09T12:00:00.000Z");
const secret = "leased-worker-task-secret".padEnd(40, "x");

function harness() {
  let monotonic = 0;
  return {
    clock: {
      monotonicNow: () => monotonic,
      sleep: async ms => { await new Promise(resolve => setTimeout(resolve, 1)); monotonic += ms; }
    },
    serverNow: () => new Date(start + monotonic).toISOString(),
    monotonicNow: () => monotonic
  };
}

function heartbeat(h, transport, signal) {
  return {
    workerId: "worker-task-1",
    secret,
    jobId: "job-task-1",
    leaseGeneration: 3,
    initialLeaseExpiresAt: new Date(start + 5_000).toISOString(),
    serverTimeAnchor: { serverNow: new Date(start).toISOString(), monotonicNow: h.monotonicNow() },
    transport,
    signal,
    heartbeatIntervalMs: 100,
    retryIntervalMs: 50,
    safetyMarginMs: 1_000,
    clock: h.clock
  };
}

test("returns task result and stops heartbeat when task finishes first", async () => {
  const h = harness();
  let heartbeats = 0;
  const result = await runLeasedWorkerTask({
    heartbeat: heartbeat(h, { async post() { heartbeats++; return { status: "stale" }; } }),
    async execute(signal) {
      assert.equal(signal.aborted, false);
      return "ok";
    }
  });
  assert.deepEqual(result, { status: "completed", value: "ok" });
  assert.equal(heartbeats, 0);
});

test("aborts task and invokes host termination when lease is stale", async () => {
  const h = harness();
  let taskAborted = false;
  const terminated = [];
  const result = await runLeasedWorkerTask({
    heartbeat: heartbeat(h, { async post() { return { status: "stale" }; } }),
    async execute(signal) {
      return new Promise(resolve => signal.addEventListener("abort", () => {
        taskAborted = true;
        resolve("aborted");
      }, { once: true }));
    },
    terminate: async reason => terminated.push(reason)
  });
  assert.deepEqual(result, { status: "lease-lost", reason: "stale" });
  assert.equal(taskAborted, true);
  assert.deepEqual(terminated, ["stale"]);
});

test("still terminates the task when lease-loss notification throws", async () => {
  const h = harness();
  let taskAborted = false;
  const terminated = [];
  const result = await runLeasedWorkerTask({
    heartbeat: heartbeat(h, { async post() { return { status: "stale" }; } }),
    onLeaseLost() { throw new Error("telemetry unavailable"); },
    async execute(signal) {
      return new Promise(resolve => signal.addEventListener("abort", () => {
        taskAborted = true;
        resolve("aborted");
      }, { once: true }));
    },
    terminate: async reason => terminated.push(reason)
  });
  assert.deepEqual(result, { status: "lease-lost", reason: "stale" });
  assert.equal(taskAborted, true);
  assert.deepEqual(terminated, ["stale"]);
});

test("external cancellation before the executor microtask prevents task startup", async () => {
  const h = harness();
  const controller = new AbortController();
  let taskStarted = false;
  const terminated = [];
  const resultPromise = runLeasedWorkerTask({
    heartbeat: heartbeat(h, { async post() { return { status: "stale" }; } }),
    signal: controller.signal,
    terminate: async reason => { terminated.push(reason); },
    async execute() {
      taskStarted = true;
      return "should-not-run";
    }
  });
  // Abort synchronously after dispatching the async function but before its
  // scheduled executor microtask gets a chance to start.
  controller.abort();
  const result = await resultPromise;
  assert.deepEqual(result, { status: "cancelled" });
  assert.equal(taskStarted, false);
  assert.deepEqual(terminated, ["cancelled"]);
});

test("propagates task errors after stopping the heartbeat", async () => {
  const h = harness();
  await assert.rejects(() => runLeasedWorkerTask({
    heartbeat: heartbeat(h, { async post() { return { status: "stale" }; } }),
    async execute() { throw new Error("executor failed"); }
  }), /executor failed/);
});

test("fails closed and terminates execution when the heartbeat runtime throws", async () => {
  const h = harness();
  let taskAborted = false;
  const terminated = [];
  const reasons = [];
  const brokenClock = {
    monotonicNow() { throw new Error("monotonic clock unavailable"); },
    sleep: async () => {}
  };
  const result = await runLeasedWorkerTask({
    heartbeat: {
      ...heartbeat(h, { async post() { throw new Error("must not post"); } }),
      clock: brokenClock
    },
    async execute(signal) {
      return new Promise(resolve => signal.addEventListener("abort", () => {
        taskAborted = true;
        resolve("aborted");
      }, { once: true }));
    },
    onLeaseLost: reason => reasons.push(reason),
    terminate: async reason => terminated.push(reason)
  });
  assert.deepEqual(result, { status: "lease-lost", reason: "lease-expired" });
  assert.equal(taskAborted, true);
  assert.deepEqual(reasons, ["lease-expired"]);
  assert.deepEqual(terminated, ["lease-expired"]);
});
