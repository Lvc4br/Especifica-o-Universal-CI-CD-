const test = require("node:test");
const assert = require("node:assert/strict");
const ingressModule = import("../dist/probot-webhook-ingress.js");

const sha = "a".repeat(40);
function webhook(action = "opened", headSha = sha, deliveryId = "probot-delivery-1") {
  return {
    deliveryId,
    eventName: "pull_request",
    payload: {
      action,
      repository: { full_name: "Owner/Repo" },
      pull_request: { number: 23, head: { sha: headSha } }
    }
  };
}
function storeStub() {
  const deliveries = new Map();
  const jobs = new Map();
  return {
    deliveries,
    jobs,
    async enqueueDeliveryAndJob(record, job) {
      const digest = deliveries.get(record.deliveryId);
      if (digest !== undefined) {
        if (digest !== record.payloadDigest) throw new Error("delivery ID reused with a different payload digest");
        return "duplicate-delivery";
      }
      deliveries.set(record.deliveryId, record.payloadDigest);
      if (jobs.has(job.id)) return "duplicate-job";
      jobs.set(job.id, job);
      return "accepted";
    }
  };
}
const options = store => ({
  store,
  now: () => new Date("2026-11-29T20:30:00.000Z")
});

test("enqueues a verified Probot pull_request event", async () => {
  const { ingestProbotVerifiedWebhook } = await ingressModule;
  const store = storeStub();
  const result = await ingestProbotVerifiedWebhook(webhook(), options(store));
  assert.deepEqual(result, { status: "processed", disposition: "accepted" });
  assert.equal(store.deliveries.size, 1);
  assert.equal(store.jobs.size, 1);
  assert.equal([...store.jobs.values()][0].repository, "owner/repo");
});

test("deduplicates Probot delivery IDs and repeated PR heads", async () => {
  const { ingestProbotVerifiedWebhook } = await ingressModule;
  const store = storeStub();
  const first = webhook();
  assert.deepEqual(await ingestProbotVerifiedWebhook(first, options(store)), {
    status: "processed", disposition: "accepted"
  });
  assert.deepEqual(await ingestProbotVerifiedWebhook(first, options(store)), {
    status: "processed", disposition: "duplicate"
  });
  assert.deepEqual(await ingestProbotVerifiedWebhook(
    webhook("opened", sha, "probot-delivery-2"), options(store)
  ), { status: "processed", disposition: "stale" });
  assert.equal(store.jobs.size, 1);
});

test("a synchronize event with a new head creates a distinct queued job", async () => {
  const { ingestProbotVerifiedWebhook } = await ingressModule;
  const store = storeStub();
  await ingestProbotVerifiedWebhook(webhook(), options(store));
  assert.deepEqual(await ingestProbotVerifiedWebhook(
    webhook("synchronize", "b".repeat(40), "probot-delivery-3"), options(store)
  ), { status: "processed", disposition: "accepted" });
  assert.equal(store.jobs.size, 2);
});

test("ignores unsupported events and actions", async () => {
  const { ingestProbotVerifiedWebhook } = await ingressModule;
  const store = storeStub();
  assert.deepEqual(await ingestProbotVerifiedWebhook({
    ...webhook(), eventName: "issues"
  }, options(store)), { status: "ignored", reason: "unsupported-event" });
  assert.deepEqual(await ingestProbotVerifiedWebhook(
    webhook("closed"), options(store)
  ), { status: "ignored", reason: "unsupported-action" });
  assert.equal(store.deliveries.size, 0);
  assert.equal(store.jobs.size, 0);
});

test("rejects malformed delivery metadata and payload fields before storage", async () => {
  const { ingestProbotVerifiedWebhook } = await ingressModule;
  const store = storeStub();
  for (const invalid of [
    { ...webhook(), deliveryId: "" },
    { ...webhook(), eventName: " pull_request " },
    { ...webhook(), payload: { action: "opened" } },
    { ...webhook(), payload: { ...webhook().payload, repository: { full_name: "bad/name/extra" } } },
    { ...webhook(), payload: { ...webhook().payload, pull_request: { number: 0, head: { sha } } } },
    { ...webhook(), payload: { ...webhook().payload, pull_request: { number: 1, head: { sha: "bad" } } } }
  ]) {
    await assert.rejects(() => ingestProbotVerifiedWebhook(invalid, options(store)));
  }
  assert.equal(store.jobs.size, 0);
});

test("detects delivery ID reuse with a different payload digest", async () => {
  const { ingestProbotVerifiedWebhook } = await ingressModule;
  const store = storeStub();
  await ingestProbotVerifiedWebhook(webhook(), options(store));
  await assert.rejects(() => ingestProbotVerifiedWebhook(
    webhook("synchronize", "c".repeat(40)), options(store)
  ), /different payload digest/);
});
