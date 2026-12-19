const test = require("node:test");
const assert = require("node:assert/strict");
const { runWorkerHeartbeatLoop, WorkerHeartbeatTransportError } = require("../dist/worker-runtime.js");

const secret = "worker-runtime-test-secret".padEnd(40, "x");
const start = Date.parse("2026-12-09T12:00:00.000Z");

function clockHarness() {
  let monotonic = 0;
  let wallClock = start;
  const sleeps = [];
  return {
    sleeps,
    clock: {
      monotonicNow: () => monotonic,
      sleep: async milliseconds => {
        sleeps.push(milliseconds);
        monotonic += milliseconds;
      }
    },
    advance: milliseconds => { monotonic += milliseconds; },
    changeWallClock: milliseconds => { wallClock += milliseconds; },
    serverNow: () => new Date(start + monotonic).toISOString()
  };
}

function baseOptions(harness, controller, transport, extra = {}) {
  return {
    workerId: "worker-runtime-1",
    secret,
    jobId: "job-runtime-1",
    leaseGeneration: 9,
    initialLeaseExpiresAt: new Date(start + 10_000).toISOString(),
    serverTimeAnchor: { serverNow: new Date(start).toISOString(), monotonicNow: 0 },
    transport,
    signal: controller.signal,
    heartbeatIntervalMs: 2_000,
    retryIntervalMs: 500,
    safetyMarginMs: 1_000,
    clock: harness.clock,
    ...extra
  };
}

function renewed(harness, generation = 9) {
  const serverNow = harness.serverNow();
  return {
    status: "renewed",
    leaseExpiresAt: new Date(Date.parse(serverNow) + 10_000).toISOString(),
    serverNow,
    leaseGeneration: generation
  };
}

test("renews the same fenced lease and stops on cooperative abort", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  let calls = 0;
  const result = await runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post(request) {
      calls++;
      assert.equal(request.headers["x-uci-worker-id"], "worker-runtime-1");
      assert.deepEqual(JSON.parse(request.rawBody.toString("utf8")), {
        jobId: "job-runtime-1", leaseGeneration: 9
      });
      assert.equal(request.timestamp, String(Math.floor(start / 1000) + 2));
      controller.abort();
      return renewed(harness);
    }
  }));
  assert.deepEqual(result, { status: "cancelled" });
  assert.equal(calls, 1);
});

test("wall-clock jumps do not change heartbeat signing or lease calculations", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  let signedTimestamp;
  const result = await runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post(request) {
      signedTimestamp = request.timestamp;
      harness.changeWallClock(86_400_000 * 30);
      controller.abort();
      return renewed(harness);
    }
  }));
  assert.deepEqual(result, { status: "cancelled" });
  assert.equal(signedTimestamp, String(Math.floor((start + 2_000) / 1000)));
});

test("fails closed on stale lease and invokes cancellation notification", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  const reasons = [];
  const result = await runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() { return { status: "stale" }; }
  }, { onLeaseLost: reason => reasons.push(reason) }));
  assert.deepEqual(result, { status: "lease-lost", reason: "stale" });
  assert.deepEqual(reasons, ["stale"]);
});

test("preserves lease-loss result when notification callback throws", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  const result = await runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() { return { status: "stale" }; }
  }, { onLeaseLost() { throw new Error("telemetry unavailable"); } }));
  assert.deepEqual(result, { status: "lease-lost", reason: "stale" });
});

test("retries transient transport errors only while lease safety window remains", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  let calls = 0;
  const result = await runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() {
      calls++;
      if (calls === 1) throw new WorkerHeartbeatTransportError("temporary network failure");
      controller.abort();
      return renewed(harness);
    }
  }));
  assert.deepEqual(result, { status: "cancelled" });
  assert.equal(calls, 2);
  assert.ok(harness.sleeps.includes(500));
});

test("stops before sending when the lease is already inside the safety margin", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  let calls = 0;
  const result = await runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() { calls++; return { status: "stale" }; }
  }, { initialLeaseExpiresAt: new Date(start + 500).toISOString() }));
  assert.deepEqual(result, { status: "lease-lost", reason: "lease-expired" });
  assert.equal(calls, 0);
});

test("rejects a heartbeat response for a different fencing generation", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  const result = await runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() { return renewed(harness, 10); }
  }));
  assert.deepEqual(result, { status: "lease-lost", reason: "generation-mismatch" });
});

test("rejects non-canonical initial lease expiry before contacting transport", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(() => runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() { calls++; return { status: "stale" }; }
  }, { initialLeaseExpiresAt: "2026-12-09T12:00:10Z" })), /canonical ISO-8601 UTC timestamp/);
  assert.equal(calls, 0);
});

test("rejects missing server time in a successful heartbeat response", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  const result = await runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() {
      return {
        status: "renewed",
        leaseExpiresAt: new Date(start + 20_000).toISOString(),
        leaseGeneration: 9
      };
    }
  }));
  assert.deepEqual(result, { status: "lease-lost", reason: "lease-expired" });
});

test("fails closed if the monotonic clock regresses", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  let reads = 0;
  const clock = {
    monotonicNow() {
      reads++;
      return reads === 1 ? 0 : -1;
    },
    sleep: async () => {}
  };
  const result = await runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() { throw new Error("must not post"); }
  }, { clock }));
  assert.deepEqual(result, { status: "lease-lost", reason: "lease-expired" });
});


test("does not retry local monotonic clock failures after a heartbeat response", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  let calls = 0;
  let reads = 0;
  const clock = {
    monotonicNow() {
      reads++;
      if (reads >= 3) throw new Error("monotonic clock failure");
      return reads === 1 ? 0 : 2_000;
    },
    sleep: harness.clock.sleep
  };
  await assert.rejects(() => runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() {
      calls++;
      return renewed(harness);
    }
  }, { clock })), /monotonic clock failure/);
  assert.equal(calls, 1);
  assert.equal(harness.sleeps.length, 1);
});

test("fails closed on an undocumented heartbeat response status without retrying", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  let calls = 0;
  const result = await runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() {
      calls++;
      return { status: "unknown", leaseGeneration: 9 };
    }
  }));
  assert.deepEqual(result, { status: "lease-lost", reason: "lease-expired" });
  assert.equal(calls, 1);
});


test("does not retry unclassified transport or protocol errors", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(() => runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() {
      calls++;
      throw new Error("invalid heartbeat protocol");
    }
  })), /invalid heartbeat protocol/);
  assert.equal(calls, 1);
  assert.equal(harness.sleeps.length, 1);
});
