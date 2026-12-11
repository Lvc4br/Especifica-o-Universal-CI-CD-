const test = require("node:test");
const assert = require("node:assert/strict");
const signerPromise = import("../dist/worker-artifact-client.js");
const authPromise = import("../dist/worker-authentication.js");

const workerId = "runner-signer-1";
const secret = "worker-client-signing-secret-with-32-plus-bytes";
const now = Date.parse("2026-12-07T16:00:00.000Z");
const rawBody = Buffer.from('{"schemaVersion":"1.0","artifact":{"passed":true}}');

test("signs exact serialized bytes compatible with the server verifier", async () => {
  const { signWorkerArtifactRequest } = await signerPromise;
  const { verifyWorkerRequest } = await authPromise;
  const signed = signWorkerArtifactRequest({
    workerId,
    secret,
    rawBody,
    now: () => now,
    nonce: "a".repeat(48)
  });
  assert.equal(signed.method, "POST");
  assert.equal(signed.path, "/api/v1/worker/artifacts");
  assert.equal(signed.timestamp, String(Math.floor(now / 1000)));
  assert.equal(signed.rawBody.equals(rawBody), true);
  assert.equal(signed.headers["x-uci-worker-signature"], signed.signature);
  const verified = await verifyWorkerRequest({
    workerId,
    method: signed.method,
    path: signed.path,
    timestamp: signed.timestamp,
    nonce: signed.nonce,
    signature: signed.signature,
    rawBody: signed.rawBody
  }, {
    credentials: {
      async getActiveSecret(id) { return id === workerId ? secret : undefined; }
    },
    now: () => now
  });
  assert.equal(verified.bodySha256.length, 64);
  assert.equal(verified.nonce, signed.nonce);
});

test("a byte change invalidates the signed request", async () => {
  const { signWorkerArtifactRequest } = await signerPromise;
  const { verifyWorkerRequest } = await authPromise;
  const signed = signWorkerArtifactRequest({
    workerId,
    secret,
    rawBody,
    now: () => now,
    nonce: "b".repeat(48)
  });
  const tampered = Buffer.from(signed.rawBody);
  tampered[tampered.length - 2] ^= 1;
  await assert.rejects(
    verifyWorkerRequest({
      workerId,
      method: signed.method,
      path: signed.path,
      timestamp: signed.timestamp,
      nonce: signed.nonce,
      signature: signed.signature,
      rawBody: tampered
    }, {
      credentials: { async getActiveSecret() { return secret; } },
      now: () => now
    }),
    error => error.name === "WorkerAuthenticationError"
  );
});

test("generates a cryptographically random nonce when one is not supplied", async () => {
  const { signWorkerArtifactRequest } = await signerPromise;
  const signed = signWorkerArtifactRequest({ workerId, secret, rawBody, now: () => now });
  assert.match(signed.nonce, /^[a-f0-9]{48}$/);
});

test("rejects weak secrets, malformed nonce and oversized bodies", async () => {
  const { signWorkerArtifactRequest } = await signerPromise;
  assert.throws(() => signWorkerArtifactRequest({
    workerId, secret: "short", rawBody, now: () => now
  }), /at least 32 characters/);
  assert.throws(() => signWorkerArtifactRequest({
    workerId, secret, rawBody, now: () => now, nonce: "not-hex"
  }), /hexadecimal/);
  assert.throws(() => signWorkerArtifactRequest({
    workerId, secret, rawBody, now: () => now, maxBodyBytes: 8
  }), /exceeds the configured limit/);
});
