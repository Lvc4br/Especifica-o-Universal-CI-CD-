const test = require("node:test");
const assert = require("node:assert/strict");
const modulePromise = import("../dist/postgres-worker-nonce-store.js");

function fakePool({ duplicate = false, failInsert = false } = {}) {
  const calls = [];
  let released = 0;
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes("INSERT INTO uci_cd_worker_nonces")) {
        if (failInsert) throw new Error("database unavailable");
        return { rows: duplicate ? [] : [{ worker_id: values[0] }], rowCount: duplicate ? 0 : 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() { released += 1; }
  };
  return {
    calls,
    get released() { return released; },
    async connect() { return client; }
  };
}

const valid = {
  workerId: "runner-east-1",
  nonce: "a".repeat(32),
  expiresAt: "2026-12-06T18:05:00.000Z"
};

test("consumes a nonce using a transaction and durable unique insert", async () => {
  const { PostgresWorkerNonceStore } = await modulePromise;
  const pool = fakePool();
  const store = new PostgresWorkerNonceStore(pool);
  assert.equal(await store.consumeNonce(valid), true);
  assert.equal(pool.calls[0].sql, "BEGIN");
  assert.match(pool.calls[1].sql, /DELETE FROM uci_cd_worker_nonces/);
  assert.match(pool.calls[2].sql, /ON CONFLICT \(worker_id, nonce\) DO NOTHING/);
  assert.equal(pool.calls[3].sql, "COMMIT");
  assert.equal(pool.released, 1);
});

test("returns false for an already consumed nonce", async () => {
  const { PostgresWorkerNonceStore } = await modulePromise;
  const pool = fakePool({ duplicate: true });
  const store = new PostgresWorkerNonceStore(pool);
  assert.equal(await store.consumeNonce(valid), false);
  assert.equal(pool.calls.at(-1).sql, "COMMIT");
});

test("rolls back and releases the connection when persistence fails", async () => {
  const { PostgresWorkerNonceStore } = await modulePromise;
  const pool = fakePool({ failInsert: true });
  const store = new PostgresWorkerNonceStore(pool);
  await assert.rejects(store.consumeNonce(valid), /database unavailable/);
  assert.equal(pool.calls.at(-1).sql, "ROLLBACK");
  assert.equal(pool.released, 1);
});

test("rejects malformed worker identity, nonce and expiry before connecting", async () => {
  const { PostgresWorkerNonceStore } = await modulePromise;
  const pool = fakePool();
  const store = new PostgresWorkerNonceStore(pool);
  await assert.rejects(store.consumeNonce({ ...valid, workerId: "bad\nworker" }), /workerId is malformed/);
  await assert.rejects(store.consumeNonce({ ...valid, nonce: "short" }), /nonce is malformed/);
  await assert.rejects(store.consumeNonce({ ...valid, expiresAt: "not-a-date" }), /valid timestamp/);
  assert.equal(pool.calls.length, 0);
});
