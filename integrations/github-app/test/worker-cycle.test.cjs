const test = require("node:test");
const assert = require("node:assert/strict");
const workerModule = import("../dist/worker-cycle.js");

const sha = "a".repeat(40);
function leasedJob(overrides = {}) {
  return {
    id: "owner/repo:12:" + sha,
    repository: "owner/repo",
    pullRequestNumber: 12,
    headSha: sha,
    state: "running",
    createdAt: "2026-11-29T20:00:00.000Z",
    updatedAt: "2026-11-29T20:00:00.000Z",
    leaseOwner: "worker-1",
    leaseExpiresAt: "2026-11-29T20:05:00.000Z",
    leaseGeneration: 3,
    attemptCount: 1,
    ...overrides
  };
}
function dependencies(overrides = {}) {
  const calls = { claims: 0, completes: [], publications: [], executions: 0 };
  const job = leasedJob();
  const input = {
    workerId: "worker-1",
    now: () => new Date("2026-11-29T20:01:00.000Z"),
    leaseDurationSeconds: 300,
    maxAttempts: 3,
    leases: {
      async claimNextQueuedJob() { calls.claims += 1; return overrides.job === undefined ? job : overrides.job; },
      async completeJob(value) { calls.completes.push(value); return overrides.completeResult ?? true; },
      async renewJobLease() { return true; }
    },
    publisher: {
      async publish(value) { calls.publications.push(value); return {}; }
    },
    execution: {
      async execute() {
        calls.executions += 1;
        if (overrides.executeError) throw new Error("secret-bearing raw error");
        return overrides.executionResult ?? { state: "success" };
      }
    },
    async resolveRepositoryContext() {
      return {
        installationId: 44,
        repositoryId: 55,
        currentHeadSha: overrides.currentHeadSha ?? sha
      };
    }
  };
  return { input, calls };
}

test("returns idle when no queued job is available", async () => {
  const { runOneWorkerCycle } = await workerModule;
  const { input, calls } = dependencies({ job: undefined });
  assert.deepEqual(await runOneWorkerCycle(input), { status: "idle" });
  assert.equal(calls.executions, 0);
});

test("publishes running, executes injected adapter and completes with fenced lease", async () => {
  const { runOneWorkerCycle } = await workerModule;
  const { input, calls } = dependencies();
  assert.deepEqual(await runOneWorkerCycle(input), {
    status: "completed", jobId: "owner/repo:12:" + sha, state: "success"
  });
  assert.equal(calls.executions, 1);
  assert.equal(calls.publications.length, 2);
  assert.equal(calls.publications[0].job.state, "running");
  assert.equal(calls.publications[1].job.state, "success");
  assert.equal(calls.completes[0].leaseGeneration, 3);
  assert.equal(calls.completes[0].workerId, "worker-1");
});

test("does not execute a superseded pull request head", async () => {
  const { runOneWorkerCycle } = await workerModule;
  const { input, calls } = dependencies({ currentHeadSha: "b".repeat(40) });
  const result = await runOneWorkerCycle(input);
  assert.equal(result.status, "completed");
  assert.equal(result.state, "cancelled");
  assert.equal(calls.executions, 0);
  assert.equal(calls.completes[0].state, "cancelled");
  assert.equal(calls.publications[0].job.state, "cancelled");
});

test("does not publish terminal result when lease fencing rejects completion", async () => {
  const { runOneWorkerCycle } = await workerModule;
  const { input, calls } = dependencies({ completeResult: false });
  const result = await runOneWorkerCycle(input);
  assert.deepEqual(result, { status: "lease-lost", jobId: "owner/repo:12:" + sha });
  assert.equal(calls.publications.length, 1);
});

test("maps thrown executor errors to a safe code without exposing the message", async () => {
  const { runOneWorkerCycle } = await workerModule;
  const { input, calls } = dependencies({ executeError: true });
  await runOneWorkerCycle(input);
  assert.equal(calls.completes[0].errorCode, "executor_error");
  assert.equal(JSON.stringify(calls.completes).includes("secret-bearing"), false);
});

test("rejects malformed executor results and repository context", async () => {
  const { runOneWorkerCycle } = await workerModule;
  const badResult = dependencies({ executionResult: { state: "queued" } });
  await assert.rejects(() => runOneWorkerCycle(badResult.input), /invalid terminal state/);
  const badContext = dependencies();
  badContext.input.resolveRepositoryContext = async () => ({
    installationId: 0, repositoryId: 55, currentHeadSha: sha
  });
  await assert.rejects(() => runOneWorkerCycle(badContext.input), /installationId/);
});

test("renews a lease while the injected executor is running", async () => {
  const { runOneWorkerCycle } = await workerModule;
  const { input, calls } = dependencies();
  input.heartbeatIntervalMs = 5;
  let renewals = 0;
  input.leases.renewJobLease = async () => { renewals += 1; return true; };
  input.execution.execute = async () => {
    await new Promise(resolve => setTimeout(resolve, 25));
    return { state: "success" };
  };
  const result = await runOneWorkerCycle(input);
  assert.equal(result.status, "completed");
  assert.ok(renewals >= 1);
});

test("aborts execution and refuses completion when lease renewal is rejected", async () => {
  const { runOneWorkerCycle } = await workerModule;
  const { input, calls } = dependencies();
  input.heartbeatIntervalMs = 5;
  input.leases.renewJobLease = async () => false;
  input.execution.execute = async ({ signal }) => new Promise(resolve => {
    signal.addEventListener("abort", () => resolve({ state: "cancelled" }), { once: true });
  });
  const result = await runOneWorkerCycle(input);
  assert.deepEqual(result, { status: "lease-lost", jobId: "owner/repo:12:" + sha });
  assert.equal(calls.completes.length, 0);
  assert.equal(calls.publications.length, 1);
});

test("rejects a heartbeat interval that is not shorter than the lease", async () => {
  const { runOneWorkerCycle } = await workerModule;
  const { input } = dependencies();
  input.heartbeatIntervalMs = 300_000;
  await assert.rejects(() => runOneWorkerCycle(input), /heartbeatIntervalMs/);
});

test("rechecks the PR head after execution and cancels a superseded result", async () => {
  const { runOneWorkerCycle } = await workerModule;
  const { input, calls } = dependencies();
  let lookups = 0;
  input.resolveRepositoryContext = async () => ({
    installationId: 44,
    repositoryId: 55,
    currentHeadSha: ++lookups === 1 ? sha : "c".repeat(40)
  });
  const result = await runOneWorkerCycle(input);
  assert.equal(result.status, "completed");
  assert.equal(result.state, "cancelled");
  assert.equal(calls.completes[0].state, "cancelled");
  assert.equal(calls.publications[1].job.state, "cancelled");
  assert.equal(calls.publications[1].currentHeadSha, "c".repeat(40));
});

test("converts malformed executor output into a safe terminal failure", async () => {
  const { runOneWorkerCycle } = await workerModule;
  const { input, calls } = dependencies({ executionResult: { state: "queued" } });
  const result = await runOneWorkerCycle(input);
  assert.equal(result.status, "completed");
  assert.equal(result.state, "failure");
  assert.equal(calls.completes[0].errorCode, "executor_invalid_result");
});
