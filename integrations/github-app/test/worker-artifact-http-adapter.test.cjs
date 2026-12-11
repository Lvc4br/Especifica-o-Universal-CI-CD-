const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const modulePromise = import("../dist/worker-artifact-http-adapter.js");
const authPromise = import("../dist/worker-authentication.js");

const workerId = "runner-http-1";
const secret = "http-adapter-secret-with-at-least-32-characters";
const now = Date.parse("2026-12-07T15:00:00.000Z");
const timestamp = String(Math.floor(now / 1000));
const job = {
  id: "owner/repo:10:" + "a".repeat(40),
  repository: "owner/repo",
  pullRequestNumber: 10,
  headSha: "a".repeat(40),
  state: "running",
  createdAt: "2026-12-07T14:50:00.000Z",
  updatedAt: "2026-12-07T14:55:00.000Z",
  leaseOwner: workerId,
  leaseExpiresAt: "2026-12-07T15:05:00.000Z",
  leaseGeneration: 4,
  attemptCount: 1
};
const artifact = {
  schemaVersion: "1.0",
  provenance: {
    jobId: job.id,
    repository: job.repository,
    pullRequestNumber: job.pullRequestNumber,
    headSha: job.headSha,
    leaseOwner: workerId,
    leaseGeneration: job.leaseGeneration,
    runId: "b".repeat(32),
    producedAt: "2026-12-07T14:59:00.000Z"
  },
  gate: {
    validPolicy: true,
    passed: true,
    evaluatedAt: "2026-12-07T14:59:00.000Z",
    counts: { error: 0, warning: 0, info: 0, hint: 0 },
    suppressedCount: 0,
    invalidDiagnosticIndexes: [],
    blockingFindings: [],
    issues: []
  },
  diagnostics: []
};
const envelope = {
  schemaVersion: "1.0",
  jobId: job.id,
  leaseGeneration: job.leaseGeneration,
  terminalState: "success",
  artifact
};

async function signedRequest({ url = "https://control.example/api/v1/worker/artifacts", method = "POST", body = envelope, signatureOverride, contentType = "application/json" } = {}) {
  const { buildWorkerRequestCanonical } = await authPromise;
  const rawBody = Buffer.from(JSON.stringify(body));
  const fields = {
    workerId,
    method,
    path: "/api/v1/worker/artifacts",
    timestamp,
    nonce: "c".repeat(32),
    rawBody
  };
  const canonical = buildWorkerRequestCanonical(fields);
  const signature = signatureOverride ??
    ("v1=" + createHmac("sha256", secret).update(canonical, "utf8").digest("hex"));
  return new Request(url, {
    method,
    headers: {
      "content-type": contentType,
      "x-uci-worker-id": workerId,
      "x-uci-worker-timestamp": timestamp,
      "x-uci-worker-nonce": fields.nonce,
      "x-uci-worker-signature": signature
    },
    body: method === "GET" ? undefined : rawBody
  });
}

function makeOptions(overrides = {}) {
  const calls = { lease: 0, persist: 0 };
  const options = {
    credentials: {
      async getActiveSecret(id) { return id === workerId ? secret : undefined; }
    },
    leases: {
      async getActiveLease() {
        calls.lease += 1;
        return job;
      },
      async persistQualityGateArtifactAndCompleteWithNonce() {
        calls.persist += 1;
        return overrides.result ?? "accepted";
      }
    },
    currentHead: {
      async getCurrentHeadSha() { return job.headSha; }
    },
    now: () => now,
    ...overrides.options
  };
  return { options, calls };
}

async function readResponse(response) {
  return { status: response.status, body: await response.json(), cache: response.headers.get("cache-control") };
}

test("accepts a correctly signed HTTPS request and returns 202 without caching", async () => {
  const { handleWorkerArtifactHttpRequest } = await modulePromise;
  const { options, calls } = makeOptions();
  const request = await signedRequest();
  const response = await readResponse(await handleWorkerArtifactHttpRequest(request, options));
  assert.equal(response.status, 202);
  assert.deepEqual(response.body, { status: "accepted" });
  assert.equal(response.cache, "no-store");
  assert.equal(calls.lease, 1);
  assert.equal(calls.persist, 1);
});

test("rejects HTTP transport and non-canonical routes before reading artifacts", async () => {
  const { handleWorkerArtifactHttpRequest } = await modulePromise;
  const { options, calls } = makeOptions();
  const insecure = await signedRequest({ url: "http://control.example/api/v1/worker/artifacts" });
  assert.equal((await handleWorkerArtifactHttpRequest(insecure, options)).status, 400);
  const wrongRoute = await signedRequest({ url: "https://control.example/api/v1/worker/other" });
  assert.equal((await handleWorkerArtifactHttpRequest(wrongRoute, options)).status, 404);
  assert.equal(calls.lease, 0);
});

test("rejects unsupported content types and missing authentication headers", async () => {
  const { handleWorkerArtifactHttpRequest } = await modulePromise;
  const { options } = makeOptions();
  const unsupported = await signedRequest({ contentType: "text/plain" });
  assert.equal((await handleWorkerArtifactHttpRequest(unsupported, options)).status, 415);
  const complete = await signedRequest();
  const headers = new Headers(complete.headers);
  headers.delete("x-uci-worker-signature");
  const missing = new Request(complete.url, { method: "POST", headers, body: JSON.stringify(envelope) });
  const response = await readResponse(await handleWorkerArtifactHttpRequest(missing, options));
  assert.equal(response.status, 401);
  assert.equal(response.body.code, "unauthorized");
});

test("rejects oversized request bodies before authentication", async () => {
  const { handleWorkerArtifactHttpRequest } = await modulePromise;
  const { options, calls } = makeOptions({ options: { maxBodyBytes: 64 } });
  const request = await signedRequest();
  assert.equal((await handleWorkerArtifactHttpRequest(request, options)).status, 413);
  assert.equal(calls.lease, 0);
  assert.equal(calls.persist, 0);
});

test("maps authentication, validation and conflict outcomes to bounded HTTP responses", async () => {
  const { handleWorkerArtifactHttpRequest } = await modulePromise;
  const { options: badAuthOptions } = makeOptions();
  const badAuth = await signedRequest({ signatureOverride: "v1=" + "0".repeat(64) });
  const authResponse = await readResponse(await handleWorkerArtifactHttpRequest(badAuth, badAuthOptions));
  assert.equal(authResponse.status, 401);
  assert.equal(authResponse.body.code, "unauthorized");

  for (const [result, expectedStatus] of [["duplicate", 200], ["replay", 409], ["stale", 409], ["superseded", 409]]) {
    const { options } = makeOptions({ result });
    const request = await signedRequest();
    assert.equal((await handleWorkerArtifactHttpRequest(request, options)).status, expectedStatus);
  }
});

test("does not expose internal errors in HTTP responses", async () => {
  const { handleWorkerArtifactHttpRequest } = await modulePromise;
  const { options } = makeOptions({
    options: {
      currentHead: {
        async getCurrentHeadSha() { throw new Error("private database or GitHub details"); }
      }
    }
  });
  const request = await signedRequest();
  const response = await readResponse(await handleWorkerArtifactHttpRequest(request, options));
  assert.equal(response.status, 500);
  assert.deepEqual(response.body, { status: "error", code: "internal_error" });
  assert.equal(JSON.stringify(response.body).includes("private"), false);
});


test("maps credential-provider outages to generic server errors, not unauthorized", async () => {
  const { handleWorkerArtifactHttpRequest } = await modulePromise;
  const { options } = makeOptions({
    options: {
      credentials: {
        async getActiveSecret() { throw new Error("secret manager is unavailable"); }
      }
    }
  });
  const request = await signedRequest();
  const response = await readResponse(await handleWorkerArtifactHttpRequest(request, options));
  assert.equal(response.status, 500);
  assert.deepEqual(response.body, { status: "error", code: "internal_error" });
});
