const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const adapterModule = import("../dist/github-webhook-http-adapter.js");

const secret = "http-adapter-test-secret";
const payload = Buffer.from(JSON.stringify({
  action: "opened",
  repository: { full_name: "owner/repo" },
  pull_request: { number: 3, head: { sha: "c".repeat(40) } }
}));
const signature = `sha256=${createHmac("sha256", secret).update(payload).digest("hex")}`;
const headers = {
  "X-Hub-Signature-256": signature,
  "X-GitHub-Delivery": "delivery-http-1",
  "X-GitHub-Event": "pull_request"
};
const request = (overrides = {}) => ({ rawBody: payload, headers, ...overrides });

test("adapts raw GitHub headers to the framework-neutral runtime", async () => {
  const { handleRawGitHubWebhookHttpRequest } = await adapterModule;
  let received;
  const response = await handleRawGitHubWebhookHttpRequest({
    async handleWebhook(input) {
      received = input;
      return { disposition: "accepted", deliveryId: "delivery-http-1" };
    }
  }, request());
  assert.equal(response.statusCode, 202);
  assert.deepEqual(response.body, { ok: true, disposition: "accepted" });
  assert.equal(received.rawBody, payload);
  assert.equal(received.signature, signature);
  assert.equal(received.deliveryId, "delivery-http-1");
  assert.equal(received.eventName, "pull_request");
});

test("maps bad signatures, oversized payloads and malformed headers to safe HTTP codes", async () => {
  const { handleRawGitHubWebhookHttpRequest } = await adapterModule;
  const runtime = { async handleWebhook() { throw new Error("GitHub webhook signature verification failed"); } };
  assert.equal((await handleRawGitHubWebhookHttpRequest(runtime, request())).statusCode, 401);
  const large = { async handleWebhook() { throw new RangeError("GitHub webhook body exceeds the configured size limit"); } };
  assert.equal((await handleRawGitHubWebhookHttpRequest(large, request())).statusCode, 413);
  const missing = await handleRawGitHubWebhookHttpRequest(runtime, {
    rawBody: payload,
    headers: { "x-github-event": "pull_request" }
  });
  assert.equal(missing.statusCode, 401);
  const duplicate = await handleRawGitHubWebhookHttpRequest(runtime, {
    rawBody: payload,
    headers: {
      "x-hub-signature-256": [signature, signature],
      "x-github-delivery": "delivery-http-1",
      "x-github-event": "pull_request"
    }
  });
  assert.equal(duplicate.statusCode, 401);
});

test("maps delivery conflicts, invalid payloads and storage failures without leaking internals", async () => {
  const { handleRawGitHubWebhookHttpRequest } = await adapterModule;
  const conflict = { async handleWebhook() { throw new Error("Webhook delivery ID was reused with a different payload digest"); } };
  assert.deepEqual(await handleRawGitHubWebhookHttpRequest(conflict, request()), {
    statusCode: 409, body: { ok: false, errorCode: "delivery_conflict" }
  });
  const invalid = { async handleWebhook() { throw new TypeError("Webhook pull request number is invalid"); } };
  assert.deepEqual(await handleRawGitHubWebhookHttpRequest(invalid, request()), {
    statusCode: 400, body: { ok: false, errorCode: "invalid_webhook_request" }
  });
  const unavailable = { async handleWebhook() { throw new Error("database password must not leak"); } };
  assert.deepEqual(await handleRawGitHubWebhookHttpRequest(unavailable, request()), {
    statusCode: 503, body: { ok: false, errorCode: "webhook_processing_unavailable" }
  });
});

test("rejects missing raw body and never parses JSON in the adapter", async () => {
  const { handleRawGitHubWebhookHttpRequest } = await adapterModule;
  const runtime = { async handleWebhook() { throw new Error("must not be called"); } };
  assert.deepEqual(await handleRawGitHubWebhookHttpRequest(runtime, {
    rawBody: undefined,
    headers
  }), { statusCode: 400, body: { ok: false, errorCode: "raw_body_required" } });
});
