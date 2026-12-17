const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const verifierModule = import("../dist/github-webhook-signature.js");

function signature(body, secret) {
  return `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
}

test("verifies exact raw body bytes and returns a stable digest", async () => {
  const { verifyGitHubWebhook } = await verifierModule;
  const body = Buffer.from('{ "action": "opened" }');
  const secret = "test-webhook-secret";
  const result = verifyGitHubWebhook({
    rawBody: body,
    signature: signature(body, secret),
    deliveryId: "delivery-123",
    secret
  });
  assert.equal(result.deliveryId, "delivery-123");
  assert.match(result.bodySha256, /^[a-f0-9]{64}$/);
});

test("rejects a modified body and a signature from another secret", async () => {
  const { verifyGitHubWebhook } = await verifierModule;
  const body = Buffer.from('{"action":"opened"}');
  const valid = signature(body, "secret-a");
  assert.throws(() => verifyGitHubWebhook({
    rawBody: Buffer.from('{"action":"closed"}'),
    signature: valid,
    deliveryId: "delivery-1",
    secret: "secret-a"
  }), /verification failed/);
  assert.throws(() => verifyGitHubWebhook({
    rawBody: body, signature: valid, deliveryId: "delivery-1", secret: "secret-b"
  }), /verification failed/);
});

test("rejects missing, malformed and non-hex signatures", async () => {
  const { verifyGitHubWebhook } = await verifierModule;
  const base = { rawBody: Buffer.from("body"), deliveryId: "delivery-1", secret: "secret" };
  for (const signatureValue of [undefined, "", "sha1=abcd", `sha256=${"z".repeat(64)}`, "sha256=abcd"]) {
    assert.throws(() => verifyGitHubWebhook({ ...base, signature: signatureValue }), /signature is missing or malformed/);
  }
});

test("rejects missing or malformed delivery IDs and missing secrets", async () => {
  const { verifyGitHubWebhook } = await verifierModule;
  const body = Buffer.from("body");
  const valid = signature(body, "secret");
  for (const deliveryId of [undefined, "", " padded ", "bad\nvalue", "x".repeat(257)]) {
    assert.throws(() => verifyGitHubWebhook({
      rawBody: body, signature: valid, deliveryId, secret: "secret"
    }), /delivery ID is missing or malformed/);
  }
  assert.throws(() => verifyGitHubWebhook({
    rawBody: body, signature: valid, deliveryId: "delivery-1", secret: ""
  }), /webhook secret is required/);
});

test("uses the exact byte representation rather than parsed JSON equivalence", async () => {
  const { verifyGitHubWebhook } = await verifierModule;
  const compact = Buffer.from('{"action":"opened"}');
  const spaced = Buffer.from('{ "action": "opened" }');
  const validForCompact = signature(compact, "secret");
  assert.throws(() => verifyGitHubWebhook({
    rawBody: spaced, signature: validForCompact, deliveryId: "delivery-1", secret: "secret"
  }), /verification failed/);
});
