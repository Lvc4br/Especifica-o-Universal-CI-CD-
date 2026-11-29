const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const ingressModule = import("../dist/github-webhook-ingress.js");

const secret = "ingress-test-secret";
const sha = "a".repeat(40);

function makeRequest(payload, options = {}) {
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  return {
    rawBody,
    signature: options.signature ?? signature,
    deliveryId: options.deliveryId ?? "delivery-1",
    eventName: options.eventName ?? "pull_request",
    secret,
    now: () => new Date("2026-11-29T20:00:00.000Z")
  };
}

function payload(action = "opened", headSha = sha) {
  return {
    action,
    repository: { full_name: "Owner/Example-Repo" },
    pull_request: { number: 17, head: { sha: headSha } }
  };
}

function storeStub() {
  const deliveries = new Map();
  const jobs = new Map();
  return {
    deliveries,
    jobs,
    async enqueueDeliveryAndJob(delivery, job) {
      const oldDigest = deliveries.get(delivery.deliveryId);
      if (oldDigest !== undefined) {
        if (oldDigest !== delivery.payloadDigest) throw new Error("delivery digest mismatch");
        return "duplicate-delivery";
      }
      deliveries.set(delivery.deliveryId, delivery.payloadDigest);
      if (jobs.has(job.id)) return "duplicate-job";
      jobs.set(job.id, job);
      return "accepted";
    }
  };
}

test("verifies raw body and atomically queues an opened pull request", async () => {
  const { ingestGitHubWebhook } = await ingressModule;
  const store = storeStub();
  const result = await ingestGitHubWebhook({ ...makeRequest(payload()), store });
  assert.deepEqual(result, { status: "processed", disposition: "accepted" });
  assert.equal(store.deliveries.size, 1);
  assert.equal(store.jobs.size, 1);
  const job = [...store.jobs.values()][0];
  assert.equal(job.repository, "owner/example-repo");
  assert.equal(job.pullRequestNumber, 17);
  assert.equal(job.headSha, sha);
  assert.equal(job.state, "queued");
  assert.equal(job.createdAt, "2026-11-29T20:00:00.000Z");
});

test("deduplicates repeated delivery IDs and distinct deliveries for the same PR head", async () => {
  const { ingestGitHubWebhook } = await ingressModule;
  const store = storeStub();
  const first = makeRequest(payload(), { deliveryId: "delivery-a" });
  assert.deepEqual(await ingestGitHubWebhook({ ...first, store }), {
    status: "processed", disposition: "accepted"
  });
  assert.deepEqual(await ingestGitHubWebhook({ ...first, store }), {
    status: "processed", disposition: "duplicate"
  });
  const second = makeRequest(payload(), { deliveryId: "delivery-b" });
  assert.deepEqual(await ingestGitHubWebhook({ ...second, store }), {
    status: "processed", disposition: "stale"
  });
  assert.equal(store.deliveries.size, 2);
  assert.equal(store.jobs.size, 1);
});

test("accepts synchronize for a new head as a new job", async () => {
  const { ingestGitHubWebhook } = await ingressModule;
  const store = storeStub();
  await ingestGitHubWebhook({ ...makeRequest(payload("opened")), store });
  const nextSha = "b".repeat(40);
  const result = await ingestGitHubWebhook({
    ...makeRequest(payload("synchronize", nextSha), { deliveryId: "delivery-next" }),
    store
  });
  assert.deepEqual(result, { status: "processed", disposition: "accepted" });
  assert.equal(store.jobs.size, 2);
});

test("verifies signatures before parsing or touching storage", async () => {
  const { ingestGitHubWebhook } = await ingressModule;
  let calls = 0;
  const store = { async enqueueDeliveryAndJob() { calls += 1; return "accepted"; } };
  const request = makeRequest(payload(), { signature: `sha256=${"0".repeat(64)}` });
  await assert.rejects(() => ingestGitHubWebhook({ ...request, store }), /verification failed/);
  assert.equal(calls, 0);
});

test("ignores unrelated event types and unsupported pull request actions", async () => {
  const { ingestGitHubWebhook } = await ingressModule;
  const store = storeStub();
  assert.deepEqual(await ingestGitHubWebhook({
    ...makeRequest({ action: "created" }, { eventName: "issues" }),
    store
  }), { status: "ignored", reason: "unsupported-event" });
  assert.deepEqual(await ingestGitHubWebhook({
    ...makeRequest(payload("closed"), { deliveryId: "delivery-closed" }),
    store
  }), { status: "ignored", reason: "unsupported-action" });
  assert.equal(store.deliveries.size, 0);
  assert.equal(store.jobs.size, 0);
});

test("rejects malformed JSON, repository, PR number, SHA and event headers", async () => {
  const { ingestGitHubWebhook } = await ingressModule;
  const store = storeStub();
  let invalidCase = 0;
  const malformedJson = Buffer.from("{");
  const malformedSignature = `sha256=${createHmac("sha256", secret).update(malformedJson).digest("hex")}`;
  await assert.rejects(() => ingestGitHubWebhook({
    ...makeRequest(payload()), rawBody: malformedJson, signature: malformedSignature, store
  }), /valid JSON/);

  for (const invalid of [
    { ...payload(), repository: { full_name: "owner/repo/extra" } },
    { ...payload(), pull_request: { number: 0, head: { sha } } },
    { ...payload(), pull_request: { number: 1, head: { sha: "bad" } } }
  ]) {
    await assert.rejects(() => ingestGitHubWebhook({
      ...makeRequest(invalid), deliveryId: `delivery-invalid-${++invalidCase}`, store
    }));
  }
  await assert.rejects(() => ingestGitHubWebhook({
    ...makeRequest(payload()), eventName: " pull_request ", store
  }), /event name is missing or malformed/);
  assert.equal(store.jobs.size, 0);
});
