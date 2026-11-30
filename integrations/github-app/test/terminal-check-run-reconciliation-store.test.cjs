const test = require("node:test");
const assert = require("node:assert/strict");
const storeModule = import("../dist/terminal-check-run-reconciliation-store.js");

function poolHarness(rows = [], rowCount = 1) {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      return { rows, rowCount };
    },
    release() { calls.push({ release: true }); }
  };
  return { calls, pool: { async connect() { return client; } } };
}
const row = {
  id: "11:22:owner/repo:7:" + "a".repeat(40),
  installation_id: "11",
  repository_id: "22",
  repository: "owner/repo",
  pull_request_number: "7",
  head_sha: "a".repeat(40),
  state: "success",
  lease_generation: "3",
  check_run_reconcile_attempts: 2,
  check_run_id: "42",
  created_at: "2026-11-29T20:00:00.000Z",
  updated_at: "2026-11-29T20:01:00.000Z"
};

test("lists terminal jobs pending publication in stable oldest-first order", async () => {
  const { PostgresTerminalCheckRunReconciliationStore } = await storeModule;
  const h = poolHarness([row]);
  const store = new PostgresTerminalCheckRunReconciliationStore(h.pool);
  const jobs = await store.listPendingTerminalJobs(25, "2026-11-29T20:02:00.000Z");
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].state, "success");
  assert.equal(jobs[0].leaseGeneration, 3);
  assert.equal(jobs[0].reconciliationAttempts, 2);
  assert.equal(jobs[0].checkRunId, 42);
  assert.match(h.calls[0].sql, /check_run_published_at IS NULL/);
  assert.deepEqual(h.calls[0].values, [25, "2026-11-29T20:02:00.000Z"]);
  assert.equal(h.calls[1].release, true);
});

test("marks a terminal Check Run published only for its persisted ID", async () => {
  const { PostgresTerminalCheckRunReconciliationStore } = await storeModule;
  const h = poolHarness([], 1);
  const store = new PostgresTerminalCheckRunReconciliationStore(h.pool);
  assert.equal(await store.markTerminalCheckRunPublished({
    jobId: row.id, checkRunId: 42, publishedAt: "2026-11-29T20:02:00.000Z"
  }), true);
  assert.match(h.calls[0].sql, /check_run_id = \$3/);
  assert.match(h.calls[0].sql, /state IN/);
  assert.deepEqual(h.calls[0].values, ["2026-11-29T20:02:00.000Z", row.id, 42]);
});

test("returns false when the job changed or Check Run ID no longer matches", async () => {
  const { PostgresTerminalCheckRunReconciliationStore } = await storeModule;
  const store = new PostgresTerminalCheckRunReconciliationStore(poolHarness([], 0).pool);
  assert.equal(await store.markTerminalCheckRunPublished({
    jobId: row.id, checkRunId: 999, publishedAt: "2026-11-29T20:02:00.000Z"
  }), false);
});

test("rejects invalid limits, identifiers, timestamps and database rows", async () => {
  const { PostgresTerminalCheckRunReconciliationStore } = await storeModule;
  const store = new PostgresTerminalCheckRunReconciliationStore(poolHarness([{
    ...row, lease_generation: "0"
  }]).pool);
  await assert.rejects(() => store.listPendingTerminalJobs(0, "2026-11-29T20:02:00.000Z"), /limit/);
  await assert.rejects(() => store.listPendingTerminalJobs(501, "2026-11-29T20:02:00.000Z"), /limit/);
  await assert.rejects(() => store.listPendingTerminalJobs(1, "2026-11-29T20:02:00.000Z"), /malformed/);
  for (const malformed of [
    { ...row, installation_id: "0", id: "0:22:owner/repo:7:" + "a".repeat(40) },
    { ...row, repository_id: "0", id: "11:0:owner/repo:7:" + "a".repeat(40) },
    { ...row, id: "99:22:owner/repo:7:" + "a".repeat(40) }
  ]) {
    const malformedStore = new PostgresTerminalCheckRunReconciliationStore(poolHarness([malformed]).pool);
    await assert.rejects(() => malformedStore.listPendingTerminalJobs(1, "2026-11-29T20:02:00.000Z"), /malformed/);
  }
  const validStore = new PostgresTerminalCheckRunReconciliationStore(poolHarness().pool);
  await assert.rejects(() => validStore.markTerminalCheckRunPublished({
    jobId: "", checkRunId: 0, publishedAt: "bad"
  }), /jobId/);
});

test("records a safe failure code and durable next retry time", async () => {
  const { PostgresTerminalCheckRunReconciliationStore } = await storeModule;
  const h = poolHarness([], 1);
  const store = new PostgresTerminalCheckRunReconciliationStore(h.pool);
  assert.equal(await store.recordTerminalCheckRunFailure({
    jobId: row.id,
    failedAt: "2026-11-29T20:02:00.000Z",
    nextRetryAt: "2026-11-29T20:02:05.000Z",
    errorCode: "terminal_check_run_reconcile_failed"
  }), true);
  assert.match(h.calls[0].sql, /check_run_reconcile_attempts = check_run_reconcile_attempts \+ 1/);
  assert.deepEqual(h.calls[0].values, [
    "2026-11-29T20:02:05.000Z", "terminal_check_run_reconcile_failed", row.id
  ]);
});
