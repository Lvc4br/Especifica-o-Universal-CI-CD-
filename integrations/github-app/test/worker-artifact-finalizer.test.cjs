const test = require("node:test");
const assert = require("node:assert/strict");
const { createWorkerArtifactFinalizer, WorkerArtifactNotAcceptedError } = require("../dist/worker-artifact-finalizer.js");

const job = {
  id: "job-1", repository: "acme/repo", pullRequestNumber: 7,
  headSha: "a".repeat(40), leaseOwner: "worker-1", leaseGeneration: 3
};
const dispatched = { job };
function artifact(overrides = {}) {
  return {
    schemaVersion: "1.0",
    provenance: {
      jobId: job.id, repository: job.repository, pullRequestNumber: job.pullRequestNumber,
      headSha: job.headSha, leaseOwner: job.leaseOwner, leaseGeneration: job.leaseGeneration,
      runId: "b".repeat(32), producedAt: "2026-12-13T12:00:00.000Z"
    },
    gate: { passed: true },
    ...overrides
  };
}
function options(overrides = {}) {
  const submissions = [];
  return {
    submissions,
    config: {
      workerId: "worker-1", workerSecret: "s".repeat(48),
      now: () => 1_800_000_000_000,
      transport: { async submit(request) { submissions.push(request); return "accepted"; } },
      async buildArtifact() { return artifact(); },
      ...overrides
    }
  };
}

test("binds and signs the trusted artifact for the exact dispatched lease", async () => {
  const h = options();
  const finalize = createWorkerArtifactFinalizer(h.config);
  await finalize(dispatched, { status: "success", result: { exitCode: 0 } });
  assert.equal(h.submissions.length, 1);
  const request = h.submissions[0];
  assert.equal(request.method, "POST");
  assert.equal(request.path, "/api/v1/worker/artifacts");
  assert.equal(request.headers["x-uci-worker-id"], "worker-1");
  const envelope = JSON.parse(request.rawBody.toString("utf8"));
  assert.equal(envelope.jobId, job.id);
  assert.equal(envelope.leaseGeneration, job.leaseGeneration);
  assert.equal(envelope.terminalState, "success");
  assert.equal(envelope.artifact.provenance.headSha, job.headSha);
  assert.match(request.signature, /^v1=[a-f0-9]{64}$/);
});

test("rejects an artifact built for a different head before submission", async () => {
  const h = options({ async buildArtifact() {
    const value = artifact();
    value.provenance.headSha = "c".repeat(40);
    return value;
  }});
  const finalize = createWorkerArtifactFinalizer(h.config);
  await assert.rejects(() => finalize(dispatched, { status: "success", result: {} }), /does not match the active lease/);
  assert.equal(h.submissions.length, 0);
});

test("does not treat stale, replayed or superseded artifacts as finalized", async () => {
  for (const status of ["stale", "replay", "superseded"]) {
    const h = options({ transport: { async submit() { return status; } } });
    const finalize = createWorkerArtifactFinalizer(h.config);
    await assert.rejects(
      () => finalize(dispatched, { status: "success", result: {} }),
      error => error instanceof WorkerArtifactNotAcceptedError && error.status === status
    );
  }
});

test("rejects a dispatch owned by another worker", async () => {
  const h = options();
  const finalize = createWorkerArtifactFinalizer(h.config);
  await assert.rejects(
    () => finalize({ job: { ...job, leaseOwner: "other-worker" } }, { status: "success", result: {} }),
    /outside this worker's lease/
  );
  assert.equal(h.submissions.length, 0);
});
