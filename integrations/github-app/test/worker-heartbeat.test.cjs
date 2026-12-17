const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac, randomBytes } = require("node:crypto");
const { buildWorkerRequestCanonical } = require("../dist/worker-authentication.js");
const { renewWorkerHeartbeat, WORKER_HEARTBEAT_PATH } = require("../dist/worker-heartbeat.js");

const secret = "test-worker-secret-".padEnd(40, "x");
const now = Date.parse("2026-12-09T12:00:00.000Z");

function request(body = { jobId: "job-1", leaseGeneration: 4 }) {
  const rawBody = Buffer.from(JSON.stringify(body));
  const timestamp = String(Math.floor(now / 1000));
  const nonce = randomBytes(16).toString("hex");
  const canonical = buildWorkerRequestCanonical({
    method: "POST", path: WORKER_HEARTBEAT_PATH, timestamp, nonce, rawBody
  });
  const signature = "v1=" + createHmac("sha256", secret).update(canonical).digest("hex");
  return {
    workerId: "worker-1", method: "POST", path: WORKER_HEARTBEAT_PATH,
    timestamp, nonce, signature, rawBody
  };
}

function fakePool({ stale = false, serverNowMs = now } = {}) {
  const seen = new Set();
  const statements = [];
  const client = {
    async query(sql, values = []) {
      statements.push({ sql, values });
      if (sql === "SELECT clock_timestamp()::text AS server_now") {
        return { rows: [{ server_now: new Date(serverNowMs).toISOString() }], rowCount: 1 };
      }
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: null };
      if (sql.includes("INSERT INTO uci_cd_worker_nonces")) {
        const key = values[0] + ":" + values[1];
        if (seen.has(key)) return { rows: [], rowCount: 0 };
        seen.add(key);
        return { rows: [{ worker_id: values[0] }], rowCount: 1 };
      }
      if (sql.includes("UPDATE uci_cd_jobs")) {
        return stale ? { rows: [], rowCount: 0 } : {
          rows: [{ lease_expires_at: new Date(now + 120000).toISOString(), server_now: new Date(now + 100).toISOString(), lease_generation: 4 }],
          rowCount: 1
        };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {}
  };
  return { pool: { connect: async () => client }, statements, seen };
}

const options = pool => ({
  pool,
  credentials: { getActiveSecret: async id => id === "worker-1" ? secret : undefined },
  now: () => now,
  leaseDurationSeconds: 120
});

test("renews an active lease and consumes the nonce in the same transaction", async () => {
  const fake = fakePool();
  const result = await renewWorkerHeartbeat(request(), options(fake.pool));
  assert.equal(result.status, "renewed");
  assert.equal(result.leaseGeneration, 4);
  assert.equal(result.serverNow, new Date(now + 100).toISOString());
  const nonceIndex = fake.statements.findIndex(x => x.sql.includes("INSERT INTO uci_cd_worker_nonces"));
  const leaseIndex = fake.statements.findIndex(x => x.sql.includes("UPDATE uci_cd_jobs"));
  const commitIndex = fake.statements.findIndex(x => x.sql === "COMMIT");
  assert.ok(nonceIndex >= 0 && leaseIndex > nonceIndex && commitIndex > leaseIndex);
  assert.match(fake.statements[leaseIndex].sql, /clock_timestamp\(\) AS server_now/);
});

test("rolls back nonce consumption when the lease is stale", async () => {
  const fake = fakePool({ stale: true });
  const result = await renewWorkerHeartbeat(request(), options(fake.pool));
  assert.deepEqual(result, { status: "stale" });
  assert.ok(fake.statements.some(x => x.sql === "ROLLBACK"));
  assert.equal(fake.statements.some(x => x.sql === "COMMIT"), false);
});

test("rejects a replay without renewing the lease", async () => {
  const fake = fakePool();
  const req = request();
  await renewWorkerHeartbeat(req, options(fake.pool));
  const result = await renewWorkerHeartbeat(req, options(fake.pool));
  assert.deepEqual(result, { status: "replay" });
  assert.equal(fake.statements.filter(x => x.sql.includes("UPDATE uci_cd_jobs")).length, 1);
});

test("rejects non-canonical routes and excessive lease durations", async () => {
  const fake = fakePool();
  await assert.rejects(() => renewWorkerHeartbeat(
    { ...request(), path: WORKER_HEARTBEAT_PATH + "?x=1" }, options(fake.pool)
  ), /canonical POST route/);
  await assert.rejects(() => renewWorkerHeartbeat(
    request(), { ...options(fake.pool), leaseDurationSeconds: 7200 }
  ), /between 15 and 3600/);
});

test("uses PostgreSQL time for authentication when the API host clock is not injected", async () => {
  const fake = fakePool();
  const result = await renewWorkerHeartbeat(request(), {
    pool: fake.pool,
    credentials: { getActiveSecret: async id => id === "worker-1" ? secret : undefined },
    leaseDurationSeconds: 120
  });
  assert.equal(result.status, "renewed");
  assert.ok(fake.statements.some(x => x.sql === "SELECT clock_timestamp()::text AS server_now"));
});

test("rejects an invalid PostgreSQL authentication clock and does not start a transaction", async () => {
  let released = 0;
  const client = {
    async query() { return { rows: [{ server_now: "not-a-date" }], rowCount: 1 }; },
    release() { released += 1; }
  };
  const pool = { connect: async () => client };
  await assert.rejects(() => renewWorkerHeartbeat(request(), {
    pool,
    credentials: { getActiveSecret: async () => secret },
    leaseDurationSeconds: 120
  }), /invalid authentication clock/);
  assert.equal(released, 1);
});

test("accepts bounded API-to-PostgreSQL clock skew in either direction", async () => {
  for (const offsetMs of [-120000, 120000]) {
    const fake = fakePool({ serverNowMs: now + offsetMs });
    const result = await renewWorkerHeartbeat(request(), {
      pool: fake.pool,
      credentials: { getActiveSecret: async () => secret },
      maxClockSkewSeconds: 300,
      leaseDurationSeconds: 120
    });
    assert.equal(result.status, "renewed");
  }
});

test("rejects a worker timestamp outside the PostgreSQL clock window", async () => {
  const fake = fakePool({ serverNowMs: now + 301000 });
  await assert.rejects(() => renewWorkerHeartbeat(request(), {
    pool: fake.pool,
    credentials: { getActiveSecret: async () => secret },
    maxClockSkewSeconds: 300,
    leaseDurationSeconds: 120
  }), /outside the accepted clock window/);
  assert.equal(fake.statements.some(x => x.sql === "BEGIN"), false);
});

test("does not query PostgreSQL for an invalid worker signature", async () => {
  const fake = fakePool();
  const req = { ...request(), signature: "v1=" + "0".repeat(64) };
  await assert.rejects(() => renewWorkerHeartbeat(req, {
    pool: fake.pool,
    credentials: { getActiveSecret: async () => secret },
    leaseDurationSeconds: 120
  }), /signature verification failed/);
  assert.equal(fake.statements.some(x => x.sql.includes("clock_timestamp()")), false);
});
