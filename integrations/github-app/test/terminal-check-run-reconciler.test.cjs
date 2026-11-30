const test = require("node:test");
const assert = require("node:assert/strict");
const reconcilerModule = import("../dist/terminal-check-run-reconciler.js");

const sha = "a".repeat(40);
const job = {
  id: "11:22:owner/repo:7:" + sha,
  installationId: 11,
  repositoryId: 22,
  repository: "owner/repo",
  pullRequestNumber: 7,
  headSha: sha,
  state: "success",
  createdAt: "2026-11-29T20:00:00.000Z",
  updatedAt: "2026-11-29T20:01:00.000Z",
  leaseGeneration: 4,
  reconciliationAttempts: 0,
  checkRunId: 42
};
function setup(overrides = {}) {
  const calls = [];
  const store = {
    async listPendingTerminalJobs(limit, now) { calls.push(["list", limit, now]); return overrides.jobs ?? [job]; },
    async markTerminalCheckRunPublished(input) { calls.push(["mark", input]); return overrides.markResult ?? true; },
    async recordTerminalCheckRunFailure(input) { calls.push(["retry", input]); return true; }
  };
  const resolver = {
    async resolve(value) {
      calls.push(["resolve", value.id]);
      if (overrides.resolveError) throw new Error("secret-bearing resolver error");
      return overrides.context ?? { installationId: 11, repositoryId: 22, currentHeadSha: sha };
    }
  };
  const publisherFactory = {
    create(installationId) {
      calls.push(["factory", installationId]);
      return {
        async publish(input) {
          calls.push(["publish", input]);
          if (overrides.publishError) throw new Error("secret-bearing publisher error");
          return { id: overrides.remoteId ?? 42 };
        }
      };
    }
  };
  return { calls, store, repositoryContextResolver: resolver, publisherFactory };
}

test("reconciles a terminal job and persists its publication marker", async () => {
  const { TerminalCheckRunReconciler } = await reconcilerModule;
  const h = setup();
  const reconciler = new TerminalCheckRunReconciler({
    ...h, workerId: "reconciler-1", now: () => new Date("2026-11-29T20:02:00.000Z")
  });
  const result = await reconciler.reconcileBatch();
  assert.deepEqual(result, { attempted: 1, published: 1, failed: 0, failedJobIds: [] });
  assert.deepEqual(h.calls.map(x => x[0]), ["list", "resolve", "factory", "publish", "mark"]);
  assert.equal(h.calls[3][1].leaseGeneration, 4);
  assert.equal(h.calls[4][1].checkRunId, 42);
});

test("continues the batch after a failed publication and returns safe job IDs", async () => {
  const { TerminalCheckRunReconciler } = await reconcilerModule;
  const h = setup({ jobs: [job, { ...job, id: "owner/repo:8:" + sha }], publishError: true });
  const reconciler = new TerminalCheckRunReconciler({
    ...h, workerId: "reconciler-1", now: () => new Date("2026-11-29T20:02:00.000Z")
  });
  const result = await reconciler.reconcileBatch();
  assert.equal(result.attempted, 2);
  assert.equal(result.failed, 2);
  assert.deepEqual(result.failedJobIds, [job.id, "owner/repo:8:" + sha]);
  assert.equal(h.calls.filter(x => x[0] === "retry").length, 2);
  assert.equal(JSON.stringify(result).includes("secret-bearing"), false);
});

test("does not mark publication when the database marker write fails", async () => {
  const { TerminalCheckRunReconciler } = await reconcilerModule;
  const h = setup({ markResult: false });
  const reconciler = new TerminalCheckRunReconciler({
    ...h, workerId: "reconciler-1", now: () => new Date("2026-11-29T20:02:00.000Z")
  });
  const result = await reconciler.reconcileBatch();
  assert.equal(result.published, 0);
  assert.equal(result.failed, 1);
});

test("validates configuration and rejects invalid repository context", async () => {
  const { TerminalCheckRunReconciler } = await reconcilerModule;
  const h = setup({ context: { installationId: 0, repositoryId: 22, currentHeadSha: sha } });
  assert.throws(() => new TerminalCheckRunReconciler({ ...h, workerId: "bad id" }), /workerId/);
  const reconciler = new TerminalCheckRunReconciler({ ...h, workerId: "reconciler-1" });
  const result = await reconciler.reconcileBatch();
  assert.equal(result.failed, 1);
});

test("schedules exponential retry using the persisted attempt count", async () => {
  const { TerminalCheckRunReconciler } = await reconcilerModule;
  const h = setup({ publishError: true, jobs: [{ ...job, reconciliationAttempts: 2 }] });
  const reconciler = new TerminalCheckRunReconciler({
    ...h,
    workerId: "reconciler-1",
    retryBaseMs: 1_000,
    retryMaxMs: 10_000,
    now: () => new Date("2026-11-29T20:02:00.000Z")
  });
  await reconciler.reconcileBatch();
  const retry = h.calls.find(x => x[0] === "retry")[1];
  assert.equal(retry.errorCode, "terminal_check_run_reconcile_failed");
  assert.equal(retry.nextRetryAt, "2026-11-29T20:02:04.000Z");
});

test("validates retry delay configuration", async () => {
  const { TerminalCheckRunReconciler } = await reconcilerModule;
  const h = setup();
  assert.throws(() => new TerminalCheckRunReconciler({
    ...h, workerId: "reconciler-1", retryBaseMs: 5_000, retryMaxMs: 1_000
  }), /retry delay configuration/);
});

test("refuses to reconcile a terminal job through another installation", async () => {
  const { TerminalCheckRunReconciler } = await reconcilerModule;
  const h = setup({ context: { installationId: 999, repositoryId: 22, currentHeadSha: sha } });
  const reconciler = new TerminalCheckRunReconciler({ ...h, workerId: "reconciler-1" });
  const result = await reconciler.reconcileBatch();
  assert.equal(result.failed, 1);
  assert.equal(h.calls.some(call => call[0] === "publish"), false);
  assert.equal(h.calls.some(call => call[0] === "retry"), true);
});
