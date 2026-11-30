const test = require("node:test");
const assert = require("node:assert/strict");
const orchestration = import("../dist/orchestration.js");

const sha = "a".repeat(40);
const input = (deliveryId = "delivery-1", headSha = sha) => ({
  delivery: { deliveryId, receivedAt: "2026-11-24T00:00:00Z", payloadDigest: "digest" },
  installationId: 123,
  repositoryId: 456,
  repository: "owner/repo",
  pullRequestNumber: 7,
  headSha,
  now: "2026-11-24T00:00:00Z"
});

function storeStub() {
  const deliveries = new Set();
  const jobs = new Map();
  return {
    async enqueueDeliveryAndJob(record, job) {
      if (deliveries.has(record.deliveryId)) return "duplicate-delivery";
      if (jobs.has(job.id)) {
        deliveries.add(record.deliveryId);
        return "duplicate-job";
      }
      // This synchronous critical section models the required atomic DB transaction.
      deliveries.add(record.deliveryId);
      jobs.set(job.id, job);
      return "accepted";
    },
    jobs,
    deliveries
  };
}

test("accepts first delivery and atomically queues a job", async () => {
  const { enqueueJob, makeJobId } = await orchestration;
  const store = storeStub();
  assert.equal(await enqueueJob(store, input()), "accepted");
  const job = store.jobs.get(makeJobId(123, 456, "owner/repo", 7, sha));
  assert.equal(job.state, "queued");
  assert.equal(job.headSha, sha);
  assert.equal(store.deliveries.size, 1);
});

test("deduplicates the same webhook delivery", async () => {
  const { enqueueJob } = await orchestration;
  const store = storeStub();
  await enqueueJob(store, input());
  assert.equal(await enqueueJob(store, input()), "duplicate");
  assert.equal(store.jobs.size, 1);
});

test("does not create a second job for the same PR head from another delivery", async () => {
  const { enqueueJob } = await orchestration;
  const store = storeStub();
  assert.equal(await enqueueJob(store, input("delivery-1")), "accepted");
  assert.equal(await enqueueJob(store, input("delivery-2")), "stale");
  assert.equal(store.jobs.size, 1);
  assert.equal(store.deliveries.size, 2);
});

test("concurrent deliveries for the same PR head create exactly one job", async () => {
  const { enqueueJob } = await orchestration;
  const store = storeStub();
  const results = await Promise.all([
    enqueueJob(store, input("delivery-a")),
    enqueueJob(store, input("delivery-b")),
    enqueueJob(store, input("delivery-c"))
  ]);
  assert.equal(results.filter((result) => result === "accepted").length, 1);
  assert.equal(results.filter((result) => result === "stale").length, 2);
  assert.equal(store.jobs.size, 1);
  assert.equal(store.deliveries.size, 3);
});

test("rejects invalid input before calling the store", async () => {
  const { enqueueJob } = await orchestration;
  let called = false;
  const store = {
    async enqueueDeliveryAndJob() {
      called = true;
      return "accepted";
    }
  };
  await assert.rejects(
    enqueueJob(store, { ...input(), installationId: 0 }),
    /installationId/);
  await assert.rejects(
    enqueueJob(store, { ...input(), repositoryId: 0 }),
    /repositoryId/);
  await assert.rejects(
    enqueueJob(store, { ...input(), headSha: "bad" }),
    /headSha must be a full SHA/
  );
  await assert.rejects(
    enqueueJob(store, { ...input(), delivery: { ...input().delivery, payloadDigest: " " } }),
    /payloadDigest is required/
  );
  assert.equal(called, false);
});

test("rejects invalid store result", async () => {
  const { enqueueJob } = await orchestration;
  const store = { async enqueueDeliveryAndJob() { return "unexpected"; } };
  await assert.rejects(enqueueJob(store, input()), /invalid enqueue result/);
});

test("state transitions enforce terminal states", async () => {
  const { transitionJob } = await orchestration;
  const job = {
    id: "x",
    repository: "r",
    pullRequestNumber: 1,
    headSha: sha,
    state: "queued",
    createdAt: "t",
    updatedAt: "t"
  };
  assert.equal(transitionJob(job, "running", "t2").state, "running");
  assert.throws(() => transitionJob(job, "success", "t2"), /Invalid job state transition/);
  assert.throws(
    () => transitionJob({ ...job, state: "success" }, "running", "t3"),
    /Invalid job state transition/
  );
});

test("detects superseded PR heads", async () => {
  const { isCurrentHead } = await orchestration;
  const job = { headSha: sha };
  assert.equal(isCurrentHead(job, sha), true);
  assert.equal(isCurrentHead(job, "b".repeat(40)), false);
});

test("separates identical repository heads across distinct GitHub App installations", async () => {
  const { enqueueJob } = await orchestration;
  const store = storeStub();
  assert.equal(await enqueueJob(store, input("delivery-installation-a")), "accepted");
  assert.equal(await enqueueJob(store, {
    ...input("delivery-installation-b"),
    installationId: 999
  }), "accepted");
  assert.equal(store.jobs.size, 2);
  const jobs = [...store.jobs.values()];
  assert.notEqual(jobs[0].id, jobs[1].id);
  assert.deepEqual(new Set(jobs.map(job => job.installationId)), new Set([123, 999]));
});
