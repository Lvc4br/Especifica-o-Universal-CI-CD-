const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const modulePromise = import("../dist/worker-authentication.js");

const workerId = "runner-east-1";
const secret = "test-worker-secret-that-is-at-least-32-bytes-long";
const now = Date.parse("2026-12-06T18:00:00.000Z");
const body = Buffer.from(JSON.stringify({ jobId: "job-123", result: "failure" }));
const timestamp = String(Math.floor(now / 1000));
const nonce = "a".repeat(32);

function nonceStore() {
  const seen = new Set();
  return {
    seen,
    async consumeNonce({ workerId: id, nonce: value }) {
      const key = id + ":" + value;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }
  };
}

async function signedRequest(overrides = {}) {
  const { buildWorkerRequestCanonical } = await modulePromise;
  const fields = {
    workerId,
    method: "POST",
    path: "/api/v1/worker/artifacts",
    timestamp,
    nonce,
    rawBody: body,
    ...overrides
  };
  const canonical = buildWorkerRequestCanonical(fields);
  const signature = "v1=" + createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
  return { ...fields, signature };
}

function options(nonces = nonceStore(), credential = secret, extra = {}) {
  return {
    credentials: { async getActiveSecret(id) { return id === workerId ? credential : undefined; } },
    nonces,
    now: () => now,
    ...extra
  };
}

test("authenticates a correctly signed worker request and returns its body digest", async () => {
  const { authenticateWorkerRequest } = await modulePromise;
  const store = nonceStore();
  const request = await signedRequest();
  const result = await authenticateWorkerRequest(request, options(store));
  assert.equal(result.workerId, workerId);
  assert.equal(result.nonce, nonce);
  assert.match(result.bodySha256, /^[a-f0-9]{64}$/);
  assert.equal(store.seen.size, 1);
});

test("rejects a changed body, path or HTTP method before consuming the nonce", async () => {
  const { authenticateWorkerRequest } = await modulePromise;
  for (const overrides of [
    { rawBody: Buffer.from("tampered") },
    { path: "/api/v1/worker/other" },
    { method: "PUT" }
  ]) {
    const store = nonceStore();
    const request = await signedRequest();
    const changed = { ...request, ...overrides };
    await assert.rejects(authenticateWorkerRequest(changed, options(store)), /signature verification failed/);
    assert.equal(store.seen.size, 0);
  }
});

test("rejects an unknown worker credential", async () => {
  const { authenticateWorkerRequest } = await modulePromise;
  const request = await signedRequest({ workerId: "unknown-worker" });
  await assert.rejects(
    authenticateWorkerRequest(request, {
      ...options(),
      credentials: { async getActiveSecret() { return undefined; } }
    }),
    /unknown, disabled or has an invalid credential/
  );
});

test("rejects timestamps outside the allowed clock window", async () => {
  const { authenticateWorkerRequest } = await modulePromise;
  const request = await signedRequest({ timestamp: String(Number(timestamp) - 301) });
  await assert.rejects(authenticateWorkerRequest(request, options()), /outside the accepted clock window/);
});

test("rejects replayed nonces after a valid request", async () => {
  const { authenticateWorkerRequest } = await modulePromise;
  const store = nonceStore();
  const request = await signedRequest();
  await authenticateWorkerRequest(request, options(store));
  await assert.rejects(authenticateWorkerRequest(request, options(store)), /nonce has already been used/);
});

test("rejects malformed signatures, nonce values and ambiguous paths", async () => {
  const { authenticateWorkerRequest } = await modulePromise;
  const request = await signedRequest();
  await assert.rejects(
    authenticateWorkerRequest({ ...request, signature: "v1=not-hex" }, options()),
    /signature header is malformed/
  );
  await assert.rejects(
    authenticateWorkerRequest({ ...request, nonce: "short" }, options()),
    /nonce must contain/
  );
  await assert.rejects(
    authenticateWorkerRequest({ ...request, path: "/api/v1/worker?admin=true" }, options()),
    /canonical path/
  );
  for (const path of [
    "/api/v1/worker/../admin",
    "/api/v1/worker/./artifacts",
    "/api/v1/worker/%2e%2e/admin",
    "/api/v1/worker/%2fadmin"
  ]) {
    await assert.rejects(
      authenticateWorkerRequest({ ...request, path }, options()),
      /canonical path/
    );
  }
});

test("enforces the request body size limit before credential lookup", async () => {
  const { authenticateWorkerRequest } = await modulePromise;
  const request = await signedRequest();
  let credentialLookups = 0;
  const configured = {
    ...options(),
    maxBodyBytes: 8,
    credentials: { async getActiveSecret() { credentialLookups += 1; return secret; } }
  };
  await assert.rejects(authenticateWorkerRequest(request, configured), /body exceeds the configured limit/);
  assert.equal(credentialLookups, 0);
});

test("rejects malformed worker identifiers and non-canonical HTTP methods", async () => {
  const { authenticateWorkerRequest } = await modulePromise;
  const request = await signedRequest();
  await assert.rejects(
    authenticateWorkerRequest({ ...request, workerId: "worker\nforged" }, options()),
    /Worker ID is malformed/
  );
  await assert.rejects(
    authenticateWorkerRequest({ ...request, method: "post" }, options()),
    /HTTP method is malformed/
  );
});

test("retains a boundary-window nonce for a full replay window after receipt", async () => {
  const { authenticateWorkerRequest } = await modulePromise;
  let captured;
  const store = {
    async consumeNonce(input) { captured = input; return true; }
  };
  const boundaryTimestamp = String(Number(timestamp) - 300);
  const request = await signedRequest({ timestamp: boundaryTimestamp });
  await authenticateWorkerRequest(request, options(store));
  assert.equal(captured.expiresAt, "2026-12-06T18:05:00.000Z");
});


test("verifies a signed request without consuming its nonce for a later atomic transaction", async () => {
  const { verifyWorkerRequest } = await modulePromise;
  const store = nonceStore();
  const request = await signedRequest();
  const verified = await verifyWorkerRequest(request, {
    credentials: { async getActiveSecret(id) { return id === workerId ? secret : undefined; } },
    now: () => now
  });
  assert.equal(verified.workerId, workerId);
  assert.equal(verified.nonce, nonce);
  assert.equal(verified.nonceExpiresAt, "2026-12-06T18:05:00.000Z");
  assert.equal(store.seen.size, 0);
});

test("checks the timestamp window only after verifying the HMAC", async () => {
  const { verifyWorkerRequest } = await modulePromise;
  const request = await signedRequest();
  let clockCalls = 0;
  await assert.rejects(() => verifyWorkerRequest(
    { ...request, signature: "v1=" + "0".repeat(64) },
    {
      credentials: { async getActiveSecret() { return secret; } },
      now: async () => { clockCalls += 1; return now; }
    }
  ), /signature verification failed/);
  assert.equal(clockCalls, 0);
});

test("supports an asynchronous authoritative authentication clock", async () => {
  const { verifyWorkerRequest } = await modulePromise;
  const request = await signedRequest();
  const result = await verifyWorkerRequest(request, {
    credentials: { async getActiveSecret() { return secret; } },
    now: async () => now
  });
  assert.equal(result.nonceExpiresAt, "2026-12-06T18:05:00.000Z");
});
