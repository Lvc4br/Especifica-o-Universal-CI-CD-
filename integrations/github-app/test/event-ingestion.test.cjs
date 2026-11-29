const test = require("node:test");
const assert = require("node:assert/strict");
const ingestionModule = import("../dist/event-ingestion.js");

function payload(overrides = {}) {
  return {
    action: "opened",
    installation: { id: 111 },
    repository: { id: 222, full_name: "owner/repo" },
    pull_request: { number: 17, head: { sha: "a".repeat(40) }, title: "Add tests", body: "Details" },
    sender: { login: "developer" },
    ...overrides
  };
}
function storeHarness(result = "accepted") {
  const calls = [];
  return {
    calls,
    store: {
      async enqueueDeliveryAndJob(delivery, job) {
        calls.push({ delivery, job });
        return result;
      }
    }
  };
}

test("queues opened PR metadata and persists installation/repository identity", async () => {
  const { ingestPullRequestWebhook } = await ingestionModule;
  const h = storeHarness();
  const disposition = await ingestPullRequestWebhook(h.store, payload(), "2026-11-29T12:00:00.000Z");
  assert.equal(disposition, "accepted");
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].job.repository, "owner/repo");
  assert.equal(h.calls[0].job.pullRequestNumber, 17);
  assert.equal(h.calls[0].job.headSha, "a".repeat(40));
  assert.equal(h.calls[0].job.installationId, 111);
  assert.equal(h.calls[0].job.repositoryId, 222);
  assert.match(h.calls[0].delivery.deliveryId, /^github-pull-request:[a-f0-9]{64}$/);
  assert.match(h.calls[0].delivery.payloadDigest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(h.calls[0].delivery.receivedAt, "2026-11-29T12:00:00.000Z");
});

test("same payload produces the same deterministic delivery identity", async () => {
  const { ingestPullRequestWebhook } = await ingestionModule;
  const h = storeHarness("duplicate-delivery");
  const event = payload();
  const first = await ingestPullRequestWebhook(h.store, event, "2026-11-29T12:00:00.000Z");
  const second = await ingestPullRequestWebhook(h.store, event, "2026-11-29T12:01:00.000Z");
  assert.equal(first, "duplicate");
  assert.equal(second, "duplicate");
  assert.equal(h.calls[0].delivery.deliveryId, h.calls[1].delivery.deliveryId);
  assert.equal(h.calls[0].delivery.payloadDigest, h.calls[1].delivery.payloadDigest);
});

test("different PR head produces a different job and delivery identity", async () => {
  const { ingestPullRequestWebhook } = await ingestionModule;
  const h = storeHarness();
  await ingestPullRequestWebhook(h.store, payload(), "2026-11-29T12:00:00.000Z");
  await ingestPullRequestWebhook(h.store, payload({
    action: "synchronize",
    pull_request: { number: 17, head: { sha: "b".repeat(40) } }
  }), "2026-11-29T12:01:00.000Z");
  assert.notEqual(h.calls[0].delivery.deliveryId, h.calls[1].delivery.deliveryId);
  assert.notEqual(h.calls[0].job.id, h.calls[1].job.id);
  assert.equal(h.calls[1].job.state, "queued");
});

test("rejects missing installation/repository identity and malformed PR metadata", async () => {
  const { ingestPullRequestWebhook } = await ingestionModule;
  const h = storeHarness();
  await assert.rejects(() => ingestPullRequestWebhook(h.store, payload({ installation: undefined })), /required objects/);
  await assert.rejects(() => ingestPullRequestWebhook(h.store, payload({
    repository: { id: 0, full_name: "owner/repo" }
  })), /repository.id/);
  await assert.rejects(() => ingestPullRequestWebhook(h.store, payload({
    pull_request: { number: 17, head: { sha: "short" } }
  })), /full SHA/);
  await assert.rejects(() => ingestPullRequestWebhook(h.store, payload({
    repository: { id: 222, full_name: "not-a-repository" }
  })), /owner\/repository/);
  assert.equal(h.calls.length, 0);
});

test("rejects unsupported actions, oversized payloads and invalid timestamps", async () => {
  const { ingestPullRequestWebhook } = await ingestionModule;
  const h = storeHarness();
  await assert.rejects(() => ingestPullRequestWebhook(h.store, payload({ action: "closed" })), /Unsupported/);
  await assert.rejects(() => ingestPullRequestWebhook(h.store, payload({ body: "x".repeat(1_000_001) })), /size limit/);
  await assert.rejects(() => ingestPullRequestWebhook(h.store, payload(), "not-a-date"), /valid timestamp/);
  assert.equal(h.calls.length, 0);
});

test("storage failures propagate so Probot can request webhook redelivery", async () => {
  const { ingestPullRequestWebhook } = await ingestionModule;
  const failure = new Error("database unavailable");
  const store = { async enqueueDeliveryAndJob() { throw failure; } };
  await assert.rejects(() => ingestPullRequestWebhook(store, payload()), error => error === failure);
});

test("Probot plugin registers only opened and synchronize ingestion handlers", async () => {
  const { createGitHubAppIngestionPlugin } = await ingestionModule;
  const h = storeHarness();
  const handlers = new Map();
  const app = { on(event, handler) { handlers.set(event, handler); } };
  createGitHubAppIngestionPlugin({ store: h.store, now: () => "2026-11-29T12:00:00.000Z" })(app);
  assert.deepEqual([...handlers.keys()], ["pull_request.opened", "pull_request.synchronize"]);
  const logs = [];
  await handlers.get("pull_request.opened")({
    payload: payload(),
    log: { info(fields, message) { logs.push({ fields, message }); } }
  });
  assert.equal(h.calls.length, 1);
  assert.equal(logs[0].fields.disposition, "accepted");
  assert.deepEqual(logs[0].fields, { disposition: "accepted" });
});
