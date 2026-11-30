const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const { ingestGitHubPullRequestWebhook } = require("../dist/github-webhook-ingestion.js");

const secret = "webhook-secret-for-tests";
const payload = {
  action: "opened",
  installation: { id: 123 },
  repository: { id: 456, full_name: "owner/repository" },
  pull_request: {
    number: 7,
    draft: false,
    merged: false,
    state: "open",
    head: { sha: "a".repeat(40) }
  }
};
function signedInput(overrides = {}) {
  const rawBody = Buffer.from(JSON.stringify(payload));
  const signature = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
  return {
    rawBody,
    signature,
    deliveryId: "delivery-001",
    eventName: "pull_request",
    secret,
    store: {
      async enqueueDeliveryAndJob(record, job) {
        this.record = record;
        this.job = job;
        return "accepted";
      }
    },
    async authorizeInstallation(input) {
      this.authorization = input;
      return true;
    },
    now: () => new Date("2026-11-29T20:00:00Z"),
    ...overrides
  };
}

test("verifies signature and atomically enqueues an eligible pull request", async () => {
  const input = signedInput();
  const result = await ingestGitHubPullRequestWebhook(input);
  assert.deepEqual(result, { status: "accepted" });
  assert.equal(input.store.record.deliveryId, "delivery-001");
  assert.match(input.store.record.payloadDigest, /^[a-f0-9]{64}$/);
  assert.equal(input.store.job.repository, "owner/repository");
  assert.equal(input.store.job.pullRequestNumber, 7);
  assert.equal(input.store.job.headSha, "a".repeat(40));
  assert.equal(input.authorization.installationId, 123);
  assert.equal(input.authorization.repositoryId, 456);
});

test("maps duplicate delivery and duplicate job to safe dispositions", async () => {
  const duplicateDelivery = signedInput({
    store: { async enqueueDeliveryAndJob() { return "duplicate-delivery"; } }
  });
  assert.deepEqual(await ingestGitHubPullRequestWebhook(duplicateDelivery), { status: "duplicate" });

  const duplicateJob = signedInput({
    store: { async enqueueDeliveryAndJob() { return "duplicate-job"; } }
  });
  assert.deepEqual(await ingestGitHubPullRequestWebhook(duplicateJob), { status: "stale" });
});

test("ignores unsupported event and action after verifying signature", async () => {
  const event = signedInput({ eventName: "issues" });
  assert.deepEqual(await ingestGitHubPullRequestWebhook(event), {
    status: "ignored", reason: "unsupported-event"
  });

  const actionPayload = { ...payload, action: "closed" };
  const rawBody = Buffer.from(JSON.stringify(actionPayload));
  const signature = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
  const action = signedInput({ rawBody, signature });
  assert.deepEqual(await ingestGitHubPullRequestWebhook(action), {
    status: "ignored", reason: "unsupported-action"
  });
});

test("ignores draft and closed pull requests", async () => {
  for (const pullRequest of [
    { ...payload.pull_request, draft: true },
    { ...payload.pull_request, state: "closed" },
    { ...payload.pull_request, merged: true }
  ]) {
    const nextPayload = { ...payload, pull_request: pullRequest };
    const rawBody = Buffer.from(JSON.stringify(nextPayload));
    const signature = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
    const input = signedInput({ rawBody, signature });
    const result = await ingestGitHubPullRequestWebhook(input);
    assert.equal(result.status, "ignored");
    assert.equal(input.store.record, undefined);
  }
});

test("rejects bad signatures before parsing, authorization or persistence", async () => {
  let authorized = false;
  let stored = false;
  const input = signedInput({
    signature: "sha256=" + "0".repeat(64),
    async authorizeInstallation() { authorized = true; return true; },
    store: { async enqueueDeliveryAndJob() { stored = true; return "accepted"; } }
  });
  await assert.rejects(() => ingestGitHubPullRequestWebhook(input), /verification failed/);
  assert.equal(authorized, false);
  assert.equal(stored, false);
});

test("rejects malformed payload fields and oversized body", async () => {
  const malformedPayload = { ...payload, repository: { id: -1, full_name: "bad name" } };
  const rawBody = Buffer.from(JSON.stringify(malformedPayload));
  const signature = "sha256=" + createHmac("sha256", secret).update(rawBody).digest("hex");
  await assert.rejects(() => ingestGitHubPullRequestWebhook(signedInput({ rawBody, signature })),
    /repository.id must be a positive safe integer/);

  await assert.rejects(() => ingestGitHubPullRequestWebhook(signedInput({
    rawBody: Buffer.alloc(1_000_001)
  })), /between 1 byte and 1 MB/);
});

test("unauthorized installation is rejected without enqueueing", async () => {
  let stored = false;
  const input = signedInput({
    async authorizeInstallation() { return false; },
    store: { async enqueueDeliveryAndJob() { stored = true; return "accepted"; } }
  });
  assert.deepEqual(await ingestGitHubPullRequestWebhook(input), { status: "unauthorized" });
  assert.equal(stored, false);
});

test("authorization service errors fail closed", async () => {
  let stored = false;
  const input = signedInput({
    async authorizeInstallation() { throw new Error("unavailable"); },
    store: { async enqueueDeliveryAndJob() { stored = true; return "accepted"; } }
  });
  assert.deepEqual(await ingestGitHubPullRequestWebhook(input), { status: "unauthorized" });
  assert.equal(stored, false);
});
