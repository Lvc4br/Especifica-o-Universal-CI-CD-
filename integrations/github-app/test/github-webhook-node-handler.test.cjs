const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const handlerModule = import("../dist/github-webhook-node-handler.js");

function fakeResponse() {
  return {
    statusCode: 200,
    headers: {},
    headersSent: false,
    destroyed: false,
    body: "",
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    end(value) { this.body = value ?? ""; this.headersSent = true; },
    destroy() { this.destroyed = true; }
  };
}
function request(chunks, overrides = {}) {
  const stream = Readable.from(chunks);
  stream.method = "POST";
  stream.url = "/webhooks/github";
  stream.headers = {
    "x-hub-signature-256": "sha256=" + "a".repeat(64),
    "x-github-delivery": "delivery-node-1",
    "x-github-event": "pull_request",
    ...overrides.headers
  };
  return Object.assign(stream, overrides);
}

test("captures exact bounded raw bytes before JSON parsing and delegates to runtime", async () => {
  const { createGitHubWebhookNodeHandler } = await handlerModule;
  const raw = Buffer.from('{ "action": "opened", "name": "á" }');
  let received;
  const handler = createGitHubWebhookNodeHandler({
    async handleWebhook(input) {
      received = input;
      return { disposition: "accepted", deliveryId: "delivery-node-1" };
    }
  });
  const response = fakeResponse();
  await handler(request([raw]), response);
  assert.equal(response.statusCode, 202);
  assert.equal(received.rawBody.toString("utf8"), raw.toString("utf8"));
  assert.equal(received.deliveryId, "delivery-node-1");
  assert.equal(response.headers["cache-control"], "no-store");
});

test("rejects wrong path, method and malformed or oversized content length", async () => {
  const { createGitHubWebhookNodeHandler } = await handlerModule;
  let calls = 0;
  const handler = createGitHubWebhookNodeHandler({ async handleWebhook() { calls += 1; return { disposition: "accepted" }; } }, { maxBodyBytes: 8 });
  const wrongPath = request([Buffer.from("x")], { url: "/elsewhere" });
  const wrongPathResponse = fakeResponse();
  await handler(wrongPath, wrongPathResponse);
  assert.equal(wrongPathResponse.statusCode, 404);

  const wrongMethod = request([Buffer.from("x")], { method: "GET" });
  const wrongMethodResponse = fakeResponse();
  await handler(wrongMethod, wrongMethodResponse);
  assert.equal(wrongMethodResponse.statusCode, 405);
  assert.equal(wrongMethodResponse.headers.allow, "POST");

  const invalidLength = request([], { headers: { "content-length": "1x" } });
  const invalidLengthResponse = fakeResponse();
  await handler(invalidLength, invalidLengthResponse);
  assert.equal(invalidLengthResponse.statusCode, 400);

  const tooLargeLength = request([], { headers: { "content-length": "9" } });
  const tooLargeResponse = fakeResponse();
  await handler(tooLargeLength, tooLargeResponse);
  assert.equal(tooLargeResponse.statusCode, 413);
  assert.equal(calls, 0);
});

test("enforces the body limit while streaming even when content-length is absent", async () => {
  const { createGitHubWebhookNodeHandler } = await handlerModule;
  let calls = 0;
  const handler = createGitHubWebhookNodeHandler({ async handleWebhook() { calls += 1; return { disposition: "accepted" }; } }, { maxBodyBytes: 8 });
  const response = fakeResponse();
  await handler(request([Buffer.from("1234"), Buffer.from("56789")], { headers: { "content-length": undefined } }), response);
  assert.equal(response.statusCode, 413);
  assert.deepEqual(JSON.parse(response.body), { ok: false, errorCode: "payload_too_large" });
  assert.equal(calls, 0);
});

test("validates handler options and safely maps runtime errors", async () => {
  const { createGitHubWebhookNodeHandler } = await handlerModule;
  const runtime = { async handleWebhook() { throw new Error("internal details"); } };
  assert.throws(() => createGitHubWebhookNodeHandler(runtime, { path: "relative" }), /route path/);
  assert.throws(() => createGitHubWebhookNodeHandler(runtime, { maxBodyBytes: 0 }), /maxBodyBytes/);
  const handler = createGitHubWebhookNodeHandler(runtime);
  const response = fakeResponse();
  await handler(request([Buffer.from("{}")]), response);
  assert.equal(response.statusCode, 503);
  assert.deepEqual(JSON.parse(response.body), { ok: false, errorCode: "webhook_processing_unavailable" });
  assert.equal(response.body.includes("internal details"), false);
});
