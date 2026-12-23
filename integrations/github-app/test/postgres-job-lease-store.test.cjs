const test = require("node:test");
const assert = require("node:assert/strict");
const { PostgresJobLeaseStore } = require("../dist/lease-store.js");

function harness(rowCount = 1) {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      return { rows: [], rowCount };
    },
    release() {}
  };
  return {
    calls,
    pool: { async connect() { return client; } }
  };
}

const identity = {
  jobId: "owner/repo:7:" + "a".repeat(40),
  workerId: "worker-a",
  leaseGeneration: 4,
  now: "2026-12-12T12:00:00.000Z"
};

test("lease renewal uses the PostgreSQL clock rather than the worker-supplied timestamp", async () => {
  const h = harness();
  const store = new PostgresJobLeaseStore(h.pool);
  assert.equal(await store.renewJobLease({
    ...identity,
    leaseDurationSeconds: 120
  }), true);

  const update = h.calls[0];
  assert.match(update.sql, /lease_expires_at = clock_timestamp\(\) \+ \(\$1 \* INTERVAL '1 second'\)/);
  assert.match(update.sql, /lease_expires_at > clock_timestamp\(\)/);
  assert.doesNotMatch(update.sql, /lease_expires_at > \$1/);
  assert.deepEqual(update.values, [120, identity.jobId, identity.workerId, identity.leaseGeneration]);
});

test("terminal completion fences expiry using the PostgreSQL clock", async () => {
  const h = harness();
  const store = new PostgresJobLeaseStore(h.pool);
  assert.equal(await store.completeJob({
    ...identity,
    state: "success"
  }), true);

  const update = h.calls[0];
  assert.match(update.sql, /updated_at = clock_timestamp\(\)/);
  assert.match(update.sql, /lease_expires_at > clock_timestamp\(\)/);
  assert.doesNotMatch(update.sql, /lease_expires_at > \$3/);
  assert.deepEqual(update.values, ["success", null, identity.jobId, identity.workerId, identity.leaseGeneration]);
});

test("expired or superseded lease cannot be renewed or completed", async () => {
  const h = harness(0);
  const store = new PostgresJobLeaseStore(h.pool);
  assert.equal(await store.renewJobLease({
    ...identity,
    leaseDurationSeconds: 120
  }), false);
  assert.equal(await store.completeJob({
    ...identity,
    state: "failure",
    errorCode: "sandbox_failed"
  }), false);
});

test("lease claims and retry exhaustion use the PostgreSQL clock, not worker time", async () => {
  const h = harness();
  const store = new PostgresJobLeaseStore(h.pool);
  await store.claimNextQueuedJob({
    workerId: identity.workerId,
    now: "1999-01-01T00:00:00.000Z",
    leaseDurationSeconds: 120,
    maxAttempts: 3
  });

  const expiry = h.calls[1];
  assert.match(expiry.sql, /lease_expires_at <= clock_timestamp\(\)/);
  assert.match(expiry.sql, /updated_at = clock_timestamp\(\)/);
  assert.doesNotMatch(expiry.sql, /lease_expires_at <= \$1/);
  assert.deepEqual(expiry.values, [3]);

  const claim = h.calls[2];
  assert.match(claim.sql, /lease_expires_at <= clock_timestamp\(\)/);
  assert.match(claim.sql, /lease_expires_at = clock_timestamp\(\) \+ \(\$2 \* INTERVAL '1 second'\)/);
  assert.match(claim.sql, /updated_at = clock_timestamp\(\)/);
  assert.doesNotMatch(claim.sql, /\$1::timestamptz/);
  assert.deepEqual(claim.values, [identity.workerId, 120, 3]);
});

test("cancelled completion atomically persists the terminal Check Run intent", async () => {
  const h = harness();
  const store = new PostgresJobLeaseStore(h.pool);
  assert.equal(await store.completeJob({ ...identity, state: "cancelled" }), true);
  assert.equal(h.calls[0].sql, "BEGIN");
  const update = h.calls.find(call => call.sql.includes("UPDATE uci_cd_jobs"));
  assert.match(update.sql, /state = 'cancelled'/);
  const outbox = h.calls.find(call => call.sql.includes("'job_cancelled'"));
  assert.ok(outbox);
  assert.deepEqual(outbox.values, [identity.jobId, JSON.stringify({
    workerId: identity.workerId, leaseGeneration: identity.leaseGeneration
  })]);
  assert.ok(h.calls.some(call => call.sql === "COMMIT"));
});
