const test = require("node:test");
const assert = require("node:assert/strict");
const { runWorkerHeartbeatLoop } = require("../dist/worker-runtime.js");

const secret = "worker-runtime-test-secret".padEnd(40, "x");
const start = Date.parse("2026-12-09T12:00:00.000Z");

function clockHarness() {
  let monotonic = 0;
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
      controller.abort();
      return {
        status: "renewed",
        leaseExpiresAt: new Date(Date.parse(harness.serverNow()) + 10_000).toISOString(),
        leaseGeneration: 9
      };
    }
  }));
  assert.deepEqual(result, { status: "cancelled" });
  assert.equal(calls, 1);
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
      if (calls === 1) throw new Error("temporary network failure");
      controller.abort();
      return {
        status: "renewed",
        leaseExpiresAt: new Date(harness.clock.now() + 10_000).toISOString(),
        leaseGeneration: 9
      };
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
  }, {
    initialLeaseExpiresAt: new Date(start + 500).toISOString()
  }));
  assert.deepEqual(result, { status: "lease-lost", reason: "lease-expired" });
  assert.equal(calls, 0);
});

test("rejects a heartbeat response for a different fencing generation", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  const result = await runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() {
      return {
        status: "renewed",
        leaseExpiresAt: new Date(harness.clock.now() + 10_000).toISOString(),
        leaseGeneration: 10
      };
    }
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

test("does not extend a lease from a non-canonical heartbeat response", async () => {
  const harness = clockHarness();
  const controller = new AbortController();
  let calls = 0;
  const result = await runWorkerHeartbeatLoop(baseOptions(harness, controller, {
    async post() {
      calls++;
      return {
        status: "renewed",
        leaseExpiresAt: "2026-12-09T12:00:10Z",
        leaseGeneration: 9
      };
    }
  }));
  assert.deepEqual(result, { status: "lease-lost", reason: "lease-expired" });
  assert.equal(calls, 1);
});
