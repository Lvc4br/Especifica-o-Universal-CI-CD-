const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

test("SIGTERM aborts the role signal and listeners are removed after graceful shutdown", async () => {
  const { runWithProcessSignals } = await import("../dist/hosted-process-signals.js");
  const source = new EventEmitter();
  let capturedSignal;
  const running = runWithProcessSignals({
    source,
    run: async signal => {
      capturedSignal = signal;
      assert.equal(signal.aborted, false);
      source.emit("SIGTERM");
      assert.equal(signal.aborted, true);
      assert.equal(signal.reason.message, "Received SIGTERM");
      return "drained";
    }
  });

  assert.equal(await running, "drained");
  assert.equal(source.listenerCount("SIGINT"), 0);
  assert.equal(source.listenerCount("SIGTERM"), 0);
  assert.equal(capturedSignal.aborted, true);
});

test("SIGINT abort is idempotent when another termination signal follows", async () => {
  const { runWithProcessSignals } = await import("../dist/hosted-process-signals.js");
  const source = new EventEmitter();
  let reason;
  await runWithProcessSignals({
    source,
    run: async signal => {
      source.emit("SIGINT");
      reason = signal.reason;
      source.emit("SIGTERM");
      assert.equal(signal.reason, reason);
    }
  });
  assert.equal(reason.message, "Received SIGINT");
  assert.equal(source.listenerCount("SIGINT"), 0);
  assert.equal(source.listenerCount("SIGTERM"), 0);
});

test("signal listeners are removed when the hosted role fails", async () => {
  const { runWithProcessSignals } = await import("../dist/hosted-process-signals.js");
  const source = new EventEmitter();
  await assert.rejects(runWithProcessSignals({
    source,
    run: async () => { throw new Error("role crashed"); }
  }), /role crashed/);
  assert.equal(source.listenerCount("SIGINT"), 0);
  assert.equal(source.listenerCount("SIGTERM"), 0);
});

test("a signal received before role startup is passed as an already-aborted signal", async () => {
  const { runWithProcessSignals } = await import("../dist/hosted-process-signals.js");
  const source = new EventEmitter();
  const pending = runWithProcessSignals({
    source,
    run: async signal => {
      assert.equal(signal.aborted, true);
      assert.equal(signal.reason.message, "Received SIGTERM");
      return "not-started";
    }
  });
  source.emit("SIGTERM");
  assert.equal(await pending, "not-started");
  assert.equal(source.listenerCount("SIGINT"), 0);
  assert.equal(source.listenerCount("SIGTERM"), 0);
});

test("invalid options are rejected before installing listeners", async () => {
  const { runWithProcessSignals } = await import("../dist/hosted-process-signals.js");
  const source = new EventEmitter();
  await assert.rejects(runWithProcessSignals({ source }), /runner is required/);
  assert.equal(source.listenerCount("SIGINT"), 0);
  assert.equal(source.listenerCount("SIGTERM"), 0);
});
