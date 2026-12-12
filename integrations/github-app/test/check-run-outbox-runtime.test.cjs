const test = require("node:test");
const assert = require("node:assert/strict");
const modulePromise = import("../dist/check-run-outbox-runtime.js");

const emptyBatch = { claimed: 0, delivered: 0, retried: 0, stale: 0 };

test("polls sequentially and aggregates outbox batch outcomes", async () => {
  const { runCheckRunOutboxLoop } = await modulePromise;
  const calls = [];
  const controller = new AbortController();
  let active = false;
  let count = 0;
  const result = await runCheckRunOutboxLoop({
    processor: {
      async processBatch() {
        assert.equal(active, false, "batches must never overlap");
        active = true;
        calls.push("process");
        count++;
        active = false;
        if (count === 2) controller.abort();
        return count === 1
          ? { claimed: 4, delivered: 3, retried: 1, stale: 1 }
          : emptyBatch;
      }
    },
    signal: controller.signal,
    sleep: async () => { calls.push("sleep"); }
  });
  assert.deepEqual(calls, ["process", "sleep", "process"]);
  assert.deepEqual(result, {
    batches: 2, claimed: 4, delivered: 3, retried: 1, stale: 1, errors: 0
  });
});

test("reports batch errors and continues polling until shutdown", async () => {
  const { runCheckRunOutboxLoop } = await modulePromise;
  const controller = new AbortController();
  const errors = [];
  let count = 0;
  const result = await runCheckRunOutboxLoop({
    processor: {
      async processBatch() {
        count++;
        if (count === 1) throw new Error("transient");
        controller.abort();
        return emptyBatch;
      }
    },
    signal: controller.signal,
    onError(error) { errors.push(error.message); },
    sleep: async () => {}
  });
  assert.deepEqual(errors, ["transient"]);
  assert.equal(result.errors, 1);
  assert.equal(result.batches, 1);
});

test("stops without claiming when already aborted and validates polling interval", async () => {
  const { runCheckRunOutboxLoop } = await modulePromise;
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const result = await runCheckRunOutboxLoop({
    processor: { async processBatch() { calls++; return emptyBatch; } },
    signal: controller.signal
  });
  assert.equal(calls, 0);
  assert.equal(result.batches, 0);
  await assert.rejects(() => runCheckRunOutboxLoop({
    processor: { async processBatch() { return emptyBatch; } },
    pollIntervalMs: 99
  }), /between 100 and 300000/);
});

test("does not start another batch after abort during the wait", async () => {
  const { runCheckRunOutboxLoop } = await modulePromise;
  const controller = new AbortController();
  let calls = 0;
  const result = await runCheckRunOutboxLoop({
    processor: { async processBatch() { calls++; return emptyBatch; } },
    signal: controller.signal,
    sleep: async () => controller.abort()
  });
  assert.equal(calls, 1);
  assert.equal(result.batches, 1);
});
