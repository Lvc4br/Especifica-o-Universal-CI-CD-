const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const intakeModule = import("../dist/github-webhook-intake.js");

const secret = "webhook-test-secret";
const sha = "a".repeat(40);
function request(payload, overrides = {}) {
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  return {
    rawBody,
    signature,
    deliveryId: "delivery-1",
    eventName: "pull_request",
    secret,
    now: () => new Date("2026-11-29T20:00:00.000Z"),
    ...overrides
  };
}
function payload(action = "opened") {
  return {
    action,
    installation: { id: 123 },
    repository: { id: 456, full_name: "owner/repo" },
    pull_request: { number: 17, head: { sha } }
  };
}
function makeStore() {
  const deliveries = new Map();
  const jobs = new Map();
  return {
    deliveries,
    jobs,
    async enqueueDeliveryAndJob(delivery, job) {
      if (deliveries.has(delivery.deliveryId)) {
        const prior = deliveries.get(delivery.deliveryId);
        if (prior !== delivery.payloadDigest) throw new Error("delivery digest conflict");
        return "duplicate-delivery";
      }
      deliveries.set(delivery.deliveryId, delivery.payloadDigest);
      if (jobs.has(job.id)) return "duplicate-job";
      jobs.set(job.id, job);
      return "accepted";
    }
  };
}

test("verifies, parses and atomically queues a supported pull request event", async () => {
  const { ingestGitHubWebhook } = await intakeModule;
  const store = makeStore();
  const result = await ingestGitHubWebhook({ ...request(payload()), store });
  assert.deepEqual(result, { disposition: "accepted", deliveryId: "delivery-1" });
  assert.equal(store.jobs.size, 1);
  assert.equal(store.deliveries.size, 1);
  const job = [...store.jobs.values()][0];
  assert.equal(job.installationId, 123);
  assert.equal(job.repositoryId, 456);
  assert.equal(job.repository, "owner/repo");
  assert.equal(job.pullRequestNumber, 17);
  assert.equal(job.headSha, sha);
  assert.equal(job.state, "queued");
});

test("deduplicates a redelivered webhook before creating another job", async () => {
  const { ingestGitHubWebhook } = await intakeModule;
  const store = makeStore();
  const req = request(payload());
  assert.equal((await ingestGitHubWebhook({ ...req, store })).disposition, "accepted");
  assert.equal((await ingestGitHubWebhook({ ...req, store })).disposition, "duplicate");
  assert.equal(store.jobs.size, 1);
});

test("does not create a second job for another delivery of the same PR head", async () => {
  const { ingestGitHubWebhook } = await intakeModule;
  const store = makeStore();
  assert.equal((await ingestGitHubWebhook({ ...request(payload()), store })).disposition, "accepted");
  assert.equal((await ingestGitHubWebhook({
    ...request(payload(), { deliveryId: "delivery-2" }), store
  })).disposition, "stale");
  assert.equal(store.jobs.size, 1);
  assert.equal(store.deliveries.size, 2);
});

test("ignores unsupported event types and actions only after signature verification", async () => {
  const { ingestGitHubWebhook } = await intakeModule;
  const store = makeStore();
  const unsupportedEvent = await ingestGitHubWebhook({
    ...request(payload(), { eventName: "issues" }), store
  });
  assert.equal(unsupportedEvent.disposition, "ignored");
  assert.equal(unsupportedEvent.reason, "unsupported-event");
  const unsupportedAction = await ingestGitHubWebhook({
    ...request(payload("closed"), { deliveryId: "delivery-2" }), store
  });
  assert.equal(unsupportedAction.disposition, "ignored");
  assert.equal(unsupportedAction.reason, "unsupported-action");
  assert.equal(store.jobs.size, 0);
  await assert.rejects(
    ingestGitHubWebhook({ ...request(payload(), { signature: "sha256=" + "0".repeat(64) }), store }),
    /verification failed/
  );
});

test("rejects malformed JSON and untrusted repository or PR fields", async () => {
  const { ingestGitHubWebhook } = await intakeModule;
  const store = makeStore();
  const malformed = Buffer.from("{");
  const malformedSignature = `sha256=${createHmac("sha256", secret).update(malformed).digest("hex")}`;
  await assert.rejects(ingestGitHubWebhook({
    ...request(payload(), { rawBody: malformed, signature: malformedSignature }), store
  }), /valid JSON/);
  let invalidIndex = 0;
  for (const badPayload of [
    { ...payload(), repository: { full_name: "owner/.." } },
    { ...payload(), repository: { full_name: "owner/../repo" } },
    { ...payload(), pull_request: { number: 0, head: { sha } } },
    { ...payload(), pull_request: { number: 17, head: { sha: "short" } } }
  ]) {
    await assert.rejects(ingestGitHubWebhook({
      ...request(badPayload, { deliveryId: `bad-${++invalidIndex}` }), store
    }));
  }
  assert.equal(store.jobs.size, 0);
});

test("enforces raw body size limit before parsing", async () => {
  const { ingestGitHubWebhook } = await intakeModule;
  const store = makeStore();
  await assert.rejects(
    ingestGitHubWebhook({ ...request(payload(), { maxBodyBytes: 2 }), store }),
    /size limit/
  );
});

test("rejects invalid event header and invalid injected clock", async () => {
  const { ingestGitHubWebhook } = await intakeModule;
  const store = makeStore();
  await assert.rejects(
    ingestGitHubWebhook({ ...request(payload(), { eventName: undefined }), store }),
    /event name is required/
  );
  await assert.rejects(
    ingestGitHubWebhook({ ...request(payload(), { now: () => new Date("invalid") }), store }),
    /invalid date/
  );
});

test("rejects missing or invalid installation and repository numeric identities", async () => {
  const { ingestGitHubWebhook } = await intakeModule;
  const store = makeStore();
  let index = 0;
  for (const badPayload of [
    { ...payload(), installation: undefined },
    { ...payload(), installation: { id: 0 } },
    { ...payload(), repository: { id: 0, full_name: "owner/repo" } },
    { ...payload(), repository: { id: 456.5, full_name: "owner/repo" } }
  ]) {
    await assert.rejects(ingestGitHubWebhook({
      ...request(badPayload), store, deliveryId: "identity-" + (++index)
    }), /installation ID|repository ID/);
  }
  assert.equal(store.jobs.size, 0);
});
