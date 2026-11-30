const test = require("node:test");
const assert = require("node:assert/strict");
const runtimeModule = import("../dist/terminal-check-run-reconciliation-runtime.js");

test("starts explicitly and stops without another reconciliation batch", async () => {
  const { TerminalCheckRunReconciliationRuntime } = await runtimeModule;
  let calls = 0;
  let release;
  const active = new Promise(resolve => { release = resolve; });
  const runtime = new TerminalCheckRunReconciliationRuntime({
    reconciler: {
      async reconcileBatch() {
        calls += 1;
        await active;
        return { attempted: 0, published: 0, failed: 0, failedJobIds: [] };
      }
    },
    idlePollIntervalMs: 100
  });
  runtime.start();
  runtime.start();
  assert.equal(runtime.getHealth().state, "running");
  const stopping = runtime.stop();
  release();
  await stopping;
  assert.equal(runtime.getHealth().state, "stopped");
  assert.equal(calls, 1);
});

test("uses idle and failure delays and reports reconciliation health", async () => {
  const { TerminalCheckRunReconciliationRuntime } = await runtimeModule;
  let calls = 0;
  const errors = [];
  const runtime = new TerminalCheckRunReconciliationRuntime({
    reconciler: {
      async reconcileBatch() {
        calls += 1;
        if (calls === 1) return { attempted: 0, published: 0, failed: 0, failedJobIds: [] };
        if (calls === 2) throw new Error("secret-bearing failure");
        return { attempted: 1, published: 1, failed: 0, failedJobIds: [] };
      }
    },
    pollIntervalMs: 100,
    idlePollIntervalMs: 100,
    failureBackoffMs: 100,
    onCycleError: code => errors.push(code)
  });
  runtime.start();
  while (calls < 3) await new Promise(resolve => setTimeout(resolve, 5));
  await runtime.stop();
  const health = runtime.getHealth();
  assert.equal(health.state, "stopped");
  assert.equal(health.cyclesCompleted, 3);
  assert.equal(health.consecutiveErrors, 0);
  assert.equal(health.lastResult.published, 1);
  assert.deepEqual(errors, ["terminal_reconciliation_cycle_error"]);
  assert.equal(JSON.stringify(health).includes("secret-bearing"), false);
});

test("stop before start is idempotent and validates options", async () => {
  const { TerminalCheckRunReconciliationRuntime } = await runtimeModule;
  const runtime = new TerminalCheckRunReconciliationRuntime({
    reconciler: { async reconcileBatch() { return { attempted: 0, published: 0, failed: 0, failedJobIds: [] }; } }
  });
  await runtime.stop();
  await runtime.stop();
  assert.equal(runtime.getHealth().state, "stopped");
  assert.throws(() => new TerminalCheckRunReconciliationRuntime({ reconciler: {} }), /reconcileBatch/);
  assert.throws(() => new TerminalCheckRunReconciliationRuntime({
    reconciler: { async reconcileBatch() { return { attempted: 0, published: 0, failed: 0, failedJobIds: [] }; } },
    pollIntervalMs: 10
  }), /pollIntervalMs/);
});
