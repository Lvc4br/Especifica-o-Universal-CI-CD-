const test = require("node:test");
const assert = require("node:assert/strict");
const runtimeModule = import("../dist/github-app-worker-runtime.js");

test("starts once, polls, and stops without starting another cycle", async () => {
  const { GitHubAppWorkerRuntime } = await runtimeModule;
  let calls = 0;
  let release;
  const first = new Promise(resolve => { release = resolve; });
  const runtime = new GitHubAppWorkerRuntime({
    worker: {
      async processNext() {
        calls += 1;
        if (calls === 1) await first;
        return { status: "idle" };
      }
    },
    idlePollIntervalMs: 10
  });

  runtime.start();
  runtime.start();
  assert.equal(runtime.getHealth().state, "running");
  assert.equal(runtime.getHealth().activeCycle, true);
  const stopping = runtime.stop();
  assert.equal(runtime.getHealth().state, "stopping");
  release();
  await stopping;
  assert.equal(runtime.getHealth().state, "stopped");
  assert.equal(calls, 1);
  assert.equal(runtime.getHealth().cyclesCompleted, 1);
});

test("uses idle and failure backoff and exposes safe health state", async () => {
  const { GitHubAppWorkerRuntime } = await runtimeModule;
  const delays = [];
  let calls = 0;
  const runtime = new GitHubAppWorkerRuntime({
    worker: {
      async processNext() {
        calls += 1;
        if (calls === 1) return { status: "idle" };
        if (calls === 2) throw new Error("secret-bearing exception");
        return { status: "completed", jobId: "job-1", state: "success" };
      }
    },
    idlePollIntervalMs: 20,
    failureBackoffMs: 30,
    pollIntervalMs: 10,
    onCycleError: code => delays.push(code)
  });
  runtime.start();
  while (calls < 3) await new Promise(resolve => setTimeout(resolve, 5));
  await runtime.stop();
  const health = runtime.getHealth();
  assert.equal(health.state, "stopped");
  assert.equal(health.cyclesCompleted, 3);
  assert.equal(health.consecutiveErrors, 0);
  assert.equal(health.lastResult.status, "completed");
  assert.deepEqual(delays, ["worker_cycle_error"]);
  assert.equal(JSON.stringify(health).includes("secret-bearing"), false);
});

test("stop is safe before start and is idempotent", async () => {
  const { GitHubAppWorkerRuntime } = await runtimeModule;
  const runtime = new GitHubAppWorkerRuntime({ worker: { async processNext() { return { status: "idle" }; } } });
  await runtime.stop();
  await runtime.stop();
  assert.equal(runtime.getHealth().state, "stopped");
});

test("validates worker and polling configuration", async () => {
  const { GitHubAppWorkerRuntime } = await runtimeModule;
  assert.throws(() => new GitHubAppWorkerRuntime({ worker: {} }), /processNext/);
  assert.throws(() => new GitHubAppWorkerRuntime({
    worker: { async processNext() { return { status: "idle" }; } },
    pollIntervalMs: 1
  }), /pollIntervalMs/);
});
