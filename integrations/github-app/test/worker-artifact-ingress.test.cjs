const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac } = require("node:crypto");
const modulePromise = import("../dist/worker-artifact-ingress.js");
const authPromise = import("../dist/worker-authentication.js");

const workerId = "runner-ingress-1";
const secret = "test-worker-ingress-secret-with-at-least-32-bytes";
const now = Date.parse("2026-12-07T14:00:00.000Z");
const timestamp = String(Math.floor(now / 1000));
const job = {
  id: "owner/repo:9:" + "a".repeat(40),
  repository: "owner/repo",
  pullRequestNumber: 9,
  headSha: "a".repeat(40),
  state: "running",
  createdAt: "2026-12-07T13:50:00.000Z",
  updatedAt: "2026-12-07T13:55:00.000Z",
  leaseOwner: workerId,
  leaseExpiresAt: "2026-12-07T14:05:00.000Z",
  leaseGeneration: 3,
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
    producedAt: "2026-12-07T13:59:00.000Z"
  },
  gate: {
    validPolicy: true,
    passed: true,
    evaluatedAt: "2026-12-07T13:59:00.000Z",
    counts: { error: 0, warning: 0, info: 0, hint: 0 },
    suppressedCount: 0,
    invalidDiagnosticIndexes: [],
    blockingFindings: [],
    issues: []
  },
  diagnostics: []
};

async function makeRequest(bodyValue, overrides = {}) {
  const { buildWorkerRequestCanonical } = await authPromise;
  const rawBody = Buffer.isBuffer(bodyValue)
    ? bodyValue
    : Buffer.from(JSON.stringify(bodyValue));
  const fields = {
    workerId,
    method: "POST",
    path: "/api/v1/worker/artifacts",
    timestamp,
    nonce: "c".repeat(32),
    rawBody,
    ...overrides
  };
  const canonical = buildWorkerRequestCanonical(fields);
  const signature = "v1=" + createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
  return { ...fields, signature };
}

function makeOptions(overrides = {}) {
  const calls = { lease: [], persist: [], currentHead: [] };
  const options = {
    credentials: {
      async getActiveSecret(id) { return id === workerId ? secret : undefined; }
    },
    leases: {
      async getActiveLease(input) {
        calls.lease.push(input);
        return Object.prototype.hasOwnProperty.call(overrides, "job") ? overrides.job : job;
      },
      async persistQualityGateArtifactAndCompleteWithNonce(input) {
        calls.persist.push(input);
        return overrides.persistResult ?? "accepted";
      }
    },
    currentHead: {
      async getCurrentHeadSha(input) {
        calls.currentHead.push(input);
        return overrides.currentHeadSha ?? job.headSha;
      }
    },
    now: () => now,
    ...overrides.options
  };
  return { options, calls };
}

test("authenticates raw bytes, validates provenance and atomically accepts the artifact", async () => {
  const { acceptWorkerQualityGateArtifact } = await modulePromise;
  const { options, calls } = makeOptions();
  const request = await makeRequest({
    schemaVersion: "1.0",
    jobId: job.id,
    leaseGeneration: job.leaseGeneration,
    terminalState: "success",
    artifact
  });
  assert.equal(await acceptWorkerQualityGateArtifact(request, options), "accepted");
  assert.equal(calls.lease.length, 1);
  assert.equal(calls.currentHead.length, 1);
  assert.equal(calls.persist.length, 1);
  assert.equal(calls.persist[0].workerId, workerId);
  assert.equal(calls.persist[0].nonce, request.nonce);
  assert.equal(calls.persist[0].nonceExpiresAt, "2026-12-07T14:05:00.000Z");
  assert.equal(calls.persist[0].artifact.provenance.runId, artifact.provenance.runId);
});

test("rejects invalid signature before parsing or touching stores", async () => {
  const { acceptWorkerQualityGateArtifact } = await modulePromise;
  const { options, calls } = makeOptions();
  const request = await makeRequest({
    schemaVersion: "1.0",
    jobId: job.id,
    leaseGeneration: job.leaseGeneration,
    terminalState: "success",
    artifact
  });
  request.rawBody = Buffer.from("{}");
  await assert.rejects(
    acceptWorkerQualityGateArtifact(request, options),
    error => error.name === "WorkerArtifactAuthenticationError"
  );
  assert.equal(calls.lease.length, 0);
  assert.equal(calls.persist.length, 0);
});

test("rejects non-canonical method and route", async () => {
  const { acceptWorkerQualityGateArtifact } = await modulePromise;
  const { options, calls } = makeOptions();
  const request = await makeRequest({});
  await assert.rejects(
    acceptWorkerQualityGateArtifact({ ...request, method: "PUT" }, options),
    error => error.code === "invalid_route"
  );
  assert.equal(calls.lease.length, 0);
});

test("rejects malformed JSON and invalid UTF-8 after signature verification", async () => {
  const { acceptWorkerQualityGateArtifact } = await modulePromise;
  const { options } = makeOptions();
  const malformed = await makeRequest(Buffer.from("{"));
  await assert.rejects(acceptWorkerQualityGateArtifact(malformed, options), /valid JSON/);
  const invalidUtf8 = await makeRequest(Buffer.from([0xff, 0xfe]));
  await assert.rejects(acceptWorkerQualityGateArtifact(invalidUtf8, options), /valid UTF-8/);
});

test("rejects envelope fields outside the versioned contract", async () => {
  const { acceptWorkerQualityGateArtifact } = await modulePromise;
  const { options } = makeOptions();
  const request = await makeRequest({
    schemaVersion: "1.0",
    jobId: job.id,
    leaseGeneration: job.leaseGeneration,
    terminalState: "success",
    artifact,
    approved: true
  });
  await assert.rejects(acceptWorkerQualityGateArtifact(request, options), /envelope fields are malformed/);
});

test("does not consume a nonce when the worker lease is stale", async () => {
  const { acceptWorkerQualityGateArtifact } = await modulePromise;
  const { options, calls } = makeOptions({ job: undefined });
  const request = await makeRequest({
    schemaVersion: "1.0",
    jobId: job.id,
    leaseGeneration: job.leaseGeneration,
    terminalState: "success",
    artifact
  });
  assert.equal(await acceptWorkerQualityGateArtifact(request, options), "stale");
  assert.equal(calls.currentHead.length, 0);
  assert.equal(calls.persist.length, 0);
});

test("rejects an artifact that does not match the leased job", async () => {
  const { acceptWorkerQualityGateArtifact } = await modulePromise;
  const { options, calls } = makeOptions();
  const request = await makeRequest({
    schemaVersion: "1.0",
    jobId: job.id,
    leaseGeneration: job.leaseGeneration,
    terminalState: "success",
    artifact: {
      ...artifact,
      provenance: { ...artifact.provenance, headSha: "f".repeat(40) }
    }
  });
  await assert.rejects(
    acceptWorkerQualityGateArtifact(request, options),
    error => error.code === "invalid_artifact"
  );
  assert.equal(calls.currentHead.length, 0);
  assert.equal(calls.persist.length, 0);
});

test("rejects a superseded pull request head before persistence", async () => {
  const { acceptWorkerQualityGateArtifact } = await modulePromise;
  const { options, calls } = makeOptions({ currentHeadSha: "f".repeat(40) });
  const request = await makeRequest({
    schemaVersion: "1.0",
    jobId: job.id,
    leaseGeneration: job.leaseGeneration,
    terminalState: "success",
    artifact
  });
  assert.equal(await acceptWorkerQualityGateArtifact(request, options), "superseded");
  assert.equal(calls.persist.length, 0);
});

test("propagates replay and idempotent storage outcomes", async () => {
  const { acceptWorkerQualityGateArtifact } = await modulePromise;
  for (const persistResult of ["replay", "duplicate", "stale"]) {
    const { options } = makeOptions({ persistResult });
    const request = await makeRequest({
      schemaVersion: "1.0",
      jobId: job.id,
      leaseGeneration: job.leaseGeneration,
      terminalState: "success",
      artifact
    }, { nonce: (persistResult === "replay" ? "d" : persistResult === "duplicate" ? "e" : "f").repeat(32) });
    assert.equal(await acceptWorkerQualityGateArtifact(request, options), persistResult);
  }
});
