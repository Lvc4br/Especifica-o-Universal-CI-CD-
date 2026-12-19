const test = require("node:test");
const assert = require("node:assert/strict");
const storeModule = import("../dist/check-run-publication-store.js");

function poolHarness(options = {}) {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes("SELECT check_run_id")) {
        return { rows: [{ check_run_id: options.checkRunId ?? null }], rowCount: 1 };
      }
      return { rows: [], rowCount: options.rowCount ?? 1 };
    },
    release() {
      calls.push({ release: true });
    }
  };
  return {
    calls,
    pool: { async connect() { return client; } }
  };
}

test("PostgreSQL publication store holds advisory lock across callback", async () => {
  const h = poolHarness();
  const { PostgresCheckRunPublicationStore } = await storeModule;
  const store = new PostgresCheckRunPublicationStore(h.pool);
  let workFinished = false;
  await store.withPublicationLock("owner/repo:4:" + "a".repeat(40), async () => {
    assert.equal(h.calls.length, 1);
    assert.match(h.calls[0].sql, /pg_advisory_lock/);
    workFinished = true;
  });
  assert.equal(workFinished, true);
  assert.match(h.calls[1].sql, /pg_advisory_unlock/);
  assert.equal(h.calls[2].release, true);
});

test("PostgreSQL publication store releases lock connection when callback fails", async () => {
  const h = poolHarness();
  const { PostgresCheckRunPublicationStore } = await storeModule;
  const store = new PostgresCheckRunPublicationStore(h.pool);
  await assert.rejects(
    () => store.withPublicationLock("job-key", async () => { throw new Error("work failed"); }),
    /work failed/
  );
  assert.match(h.calls[1].sql, /pg_advisory_unlock/);
  assert.equal(h.calls[2].release, true);
});

test("reads and persists a positive Check Run ID on the existing job row", async () => {
  const h = poolHarness({ checkRunId: "12345" });
  const { PostgresCheckRunPublicationStore } = await storeModule;
  const store = new PostgresCheckRunPublicationStore(h.pool);
  assert.equal(await store.getCheckRunId("job-1"), 12345);
  await store.saveCheckRunId("job-1", 12345);
  assert.match(h.calls[2].sql, /check_run_id = \$1/);
  assert.deepEqual(h.calls[2].values, [12345, "job-1"]);
  assert.equal(h.calls[3].release, true);
});

test("does not overwrite an already assigned Check Run ID", async () => {
  const h = poolHarness({ rowCount: 0 });
  const { PostgresCheckRunPublicationStore } = await storeModule;
  const store = new PostgresCheckRunPublicationStore(h.pool);
  await assert.rejects(() => store.saveCheckRunId("job-1", 999), /could not be persisted/);
});

test("rejects malformed stored Check Run IDs", async () => {
  const h = poolHarness({ checkRunId: "not-a-number" });
  const { PostgresCheckRunPublicationStore } = await storeModule;
  const store = new PostgresCheckRunPublicationStore(h.pool);
  await assert.rejects(() => store.getCheckRunId("job-1"), /Stored Check Run ID is invalid/);
});


test("destroys the pooled connection if the session advisory lock cannot be released", async () => {
  const calls = [];
  const unlockFailure = new Error("connection state uncertain");
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.includes("pg_advisory_unlock")) throw unlockFailure;
      return { rows: [], rowCount: 1 };
    },
    release(error) { calls.push(error); }
  };
  const { PostgresCheckRunPublicationStore } = await storeModule;
  const store = new PostgresCheckRunPublicationStore({ async connect() { return client; } });
  await assert.rejects(() => store.withPublicationLock("job-key", async () => "done"), /connection state uncertain/);
  assert.equal(calls.at(-1), unlockFailure);
});

test("preserves callback errors while destroying a connection whose lock cannot be released", async () => {
  const calls = [];
  const unlockFailure = new Error("unlock failed");
  const workFailure = new Error("publication failed");
  const client = {
    async query(sql) {
      if (sql.includes("pg_advisory_unlock")) throw unlockFailure;
      return { rows: [], rowCount: 1 };
    },
    release(error) { calls.push(error); }
  };
  const { PostgresCheckRunPublicationStore } = await storeModule;
  const store = new PostgresCheckRunPublicationStore({ async connect() { return client; } });
  await assert.rejects(() => store.withPublicationLock("job-key", async () => { throw workFailure; }), error => error === workFailure);
  assert.equal(calls.at(-1), unlockFailure);
});
