const test = require("node:test");
const assert = require("node:assert/strict");
const { runLeasedWorkerTask } = require("../dist/leased-worker-task.js");

const start = Date.parse("2026-12-09T12:00:00.000Z");
const secret = "leased-worker-task-secret".padEnd(40, "x");

function harness() {
  let now = start;
  return {
    clock: {
      now: () => now,
      sleep: async ms => { await new Promise(resolve => setTimeout(resolve, 1)); now += ms; }
    },
    now: () => now
  };
}

function heartbeat(h, transport, signal) {
  return {
    workerId: "worker-task-1",
    secret,
    jobId: "job-task-1",
    leaseGeneration: 3,
    initialLeaseExpiresAt: new Date(start + 5_000).toISOString(),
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

test("external cancellation stops both task and heartbeat", async () => {
  const h = harness();
  const controller = new AbortController();
  let taskAborted = false;
  const terminated = [];
  const resultPromise = runLeasedWorkerTask({
    heartbeat: heartbeat(h, { async post() { return { status: "stale" }; } }),
    signal: controller.signal,
    terminate: async reason => { terminated.push(reason); },
    async execute(signal) {
      return new Promise(resolve => {
        if (signal.aborted) { taskAborted = true; resolve("cancelled"); return; }
        signal.addEventListener("abort", () => {
          taskAborted = true;
          resolve("cancelled");
        }, { once: true });
      });
    }
  });
  controller.abort();
  const result = await resultPromise;
  assert.deepEqual(result, { status: "cancelled" });
  assert.equal(taskAborted, true);
  assert.deepEqual(terminated, ["cancelled"]);
});

test("propagates task errors after stopping the heartbeat", async () => {
  const h = harness();
  await assert.rejects(() => runLeasedWorkerTask({
    heartbeat: heartbeat(h, { async post() { return { status: "stale" }; } }),
    async execute() { throw new Error("executor failed"); }
  }), /executor failed/);
});
