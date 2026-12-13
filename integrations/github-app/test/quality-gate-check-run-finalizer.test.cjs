const test = require("node:test");
const assert = require("node:assert/strict");
const finalizerModule = import("../dist/quality-gate-check-run-finalizer.js");

function storedRow(overrides = {}) {
  const artifact = {
    schemaVersion: "1.0",
    provenance: {
      jobId: "owner/repo:12:" + "b".repeat(40),
      repository: "owner/repo",
      pullRequestNumber: 12,
      headSha: "b".repeat(40),
      leaseOwner: "worker-1",
      leaseGeneration: 4,
      runId: "a".repeat(32),
      producedAt: "2026-12-12T20:00:00.000Z"
    },
    gate: {
      validPolicy: true,
      passed: true,
      evaluatedAt: "2026-12-12T20:00:00.000Z",
      counts: { error: 0, warning: 0, info: 0, hint: 0 },
      suppressedCount: 0,
      invalidDiagnosticIndexes: [],
      blockingFindings: [],
      issues: []
    },
    diagnostics: []
  };
  return {
    id: artifact.provenance.jobId,
    repository: "owner/repo",
    pull_request_number: 12,
    head_sha: "b".repeat(40),
    state: "success",
    check_run_id: null,
    created_at: "2026-12-12T20:00:00.000Z",
    updated_at: "2026-12-12T20:01:00.000Z",
    lease_owner: "worker-1",
    lease_generation: 4,
    artifact,
    ...overrides
  };
}

function poolFor(row) {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    },
    release() { calls.push({ release: true }); }
  };
  return { calls, pool: { async connect() { return client; } } };
}

test("PostgreSQL reader loads only the matching fenced terminal artifact", async () => {
  const { PostgresQualityGateResultReader } = await finalizerModule;
  const h = poolFor(storedRow());
  const reader = new PostgresQualityGateResultReader(h.pool);
  const result = await reader.getTerminalResult({
    jobId: "owner/repo:12:" + "b".repeat(40),
    workerId: "worker-1",
    leaseGeneration: 4
  });
  assert.equal(result.job.state, "success");
  assert.equal(result.artifact.provenance.leaseGeneration, 4);
  assert.match(h.calls[0].sql, /artifact\.lease_generation = \$3/);
  assert.equal(h.calls[1].release, true);
});

test("returns not-ready when no committed terminal artifact matches", async () => {
  const { PostgresQualityGateResultReader, publishStoredQualityGateResult } = await finalizerModule;
  const h = poolFor(undefined);
  const reader = new PostgresQualityGateResultReader(h.pool);
  let published = false;
  const result = await publishStoredQualityGateResult(
    { jobId: "missing", workerId: "worker-1", leaseGeneration: 4 },
    {
      reader,
      publisher: { async publish() { published = true; } },
      currentHead: { async getCurrentHeadSha() { return "b".repeat(40); } },
      installationId: 1,
      repositoryId: 2
    }
  );
  assert.deepEqual(result, { status: "not-ready" });
  assert.equal(published, false);
});

test("does not publish an artifact for a superseded pull request head", async () => {
  const { publishStoredQualityGateResult } = await finalizerModule;
  let published = false;
  const result = await publishStoredQualityGateResult(
    { jobId: "owner/repo:12:" + "b".repeat(40), workerId: "worker-1", leaseGeneration: 4 },
    {
      reader: { async getTerminalResult() { return {
        job: {
          id: "owner/repo:12:" + "b".repeat(40),
          repository: "owner/repo",
          pullRequestNumber: 12,
          headSha: "b".repeat(40),
          state: "success",
          createdAt: "2026-12-12T20:00:00.000Z",
          updatedAt: "2026-12-12T20:01:00.000Z"
        },
        leaseOwner: "worker-1",
        leaseGeneration: 4,
        artifact: storedRow().artifact
      }; } },
      publisher: { async publish() { published = true; } },
      currentHead: { async getCurrentHeadSha() { return "c".repeat(40); } },
      installationId: 1,
      repositoryId: 2
    }
  );
  assert.deepEqual(result, { status: "superseded" });
  assert.equal(published, false);
});

test("publishes the stored Quality Gate with fenced identity and formatted output", async () => {
  const { publishStoredQualityGateResult } = await finalizerModule;
  let input;
  const row = storedRow();
  const result = await publishStoredQualityGateResult(
    { jobId: row.id, workerId: "worker-1", leaseGeneration: 4 },
    {
      reader: { async getTerminalResult() {
        return {
          job: {
            id: row.id,
            repository: row.repository,
            pullRequestNumber: row.pull_request_number,
            headSha: row.head_sha,
            state: row.state,
            createdAt: row.created_at,
            updatedAt: row.updated_at
          },
          leaseOwner: row.lease_owner,
          leaseGeneration: row.lease_generation,
          artifact: row.artifact
        };
      } },
      publisher: { async publish(value) {
        input = value;
        return { id: 123, name: "Universal CI/CD", head_sha: row.head_sha,
          external_id: "correlation", status: "completed", conclusion: "success",
          completed_at: "2026-12-12T20:02:00.000Z",
          output: value.qualityGate.output };
      } },
      currentHead: { async getCurrentHeadSha() { return row.head_sha; } },
      installationId: 1,
      repositoryId: 2,
      now: () => new Date("2026-12-12T20:02:00.000Z")
    }
  );
  assert.equal(result.status, "published");
  assert.equal(input.workerId, "worker-1");
  assert.equal(input.leaseGeneration, 4);
  assert.equal(input.qualityGate.passed, true);
  assert.equal(input.qualityGate.output.title, "Quality Gate aprovado");
});

test("rejects a terminal artifact whose repository or pull-request provenance differs from its job", async () => {
  const { publishStoredQualityGateResult } = await finalizerModule;
  const row = storedRow();
  const artifact = structuredClone(row.artifact);
  artifact.provenance.pullRequestNumber = 99;
  let published = false;
  await assert.rejects(
    publishStoredQualityGateResult(
      { jobId: row.id, workerId: "worker-1", leaseGeneration: 4 },
      {
        reader: { async getTerminalResult() {
          return {
            job: {
              id: row.id,
              repository: row.repository,
              pullRequestNumber: row.pull_request_number,
              headSha: row.head_sha,
              state: row.state,
              createdAt: row.created_at,
              updatedAt: row.updated_at
            },
            leaseOwner: row.lease_owner,
            leaseGeneration: row.lease_generation,
            artifact
          };
        } },
        publisher: { async publish() { published = true; } },
        currentHead: { async getCurrentHeadSha() { return row.head_sha; } },
        installationId: 1,
        repositoryId: 2
      }
    ),
    /failed validation/
  );
  assert.equal(published, false);
});

test("rejects a reader result for a different requested job ID", async () => {
  const { publishStoredQualityGateResult } = await finalizerModule;
  const row = storedRow();
  let published = false;
  await assert.rejects(
    publishStoredQualityGateResult(
      { jobId: "different-job", workerId: "worker-1", leaseGeneration: 4 },
      {
        reader: { async getTerminalResult() {
          return {
            job: {
              id: row.id,
              repository: row.repository,
              pullRequestNumber: row.pull_request_number,
              headSha: row.head_sha,
              state: row.state,
              createdAt: row.created_at,
              updatedAt: row.updated_at
            },
            leaseOwner: row.lease_owner,
            leaseGeneration: row.lease_generation,
            artifact: row.artifact
          };
        } },
        publisher: { async publish() { published = true; } },
        currentHead: { async getCurrentHeadSha() { return row.head_sha; } },
        installationId: 1,
        repositoryId: 2
      }
    ),
    /does not match the terminal fenced job/
  );
  assert.equal(published, false);
});

test("revalidates persisted artifact structure and gate counts before publishing", async () => {
  const { publishStoredQualityGateResult } = await finalizerModule;
  const row = storedRow();
  const artifact = structuredClone(row.artifact);
  artifact.gate.counts.error = 1;
  let published = false;
  await assert.rejects(
    publishStoredQualityGateResult(
      { jobId: row.id, workerId: "worker-1", leaseGeneration: 4 },
      {
        reader: { async getTerminalResult() {
          return {
            job: {
              id: row.id,
              repository: row.repository,
              pullRequestNumber: row.pull_request_number,
              headSha: row.head_sha,
              state: row.state,
              createdAt: row.created_at,
              updatedAt: row.updated_at
            },
            leaseOwner: row.lease_owner,
            leaseGeneration: row.lease_generation,
            artifact
          };
        } },
        publisher: { async publish() { published = true; } },
        currentHead: { async getCurrentHeadSha() { return row.head_sha; } },
        installationId: 1,
        repositoryId: 2
      }
    ),
    /severity counts do not match source diagnostics/
  );
  assert.equal(published, false);
});


test("does not publish a non-terminal reader result", async () => {
  const { publishStoredQualityGateResult } = await finalizerModule;
  let published = false;
  const row = storedRow();
  const result = await publishStoredQualityGateResult(
    { jobId: row.id, workerId: row.lease_owner, leaseGeneration: row.lease_generation },
    {
      reader: { async getTerminalResult() {
        return {
          job: { ...row, state: "running" },
          leaseOwner: row.lease_owner,
          leaseGeneration: row.lease_generation,
          artifact: row.artifact
        };
      } },
      publisher: { async publish() { published = true; } },
      currentHead: { async getCurrentHeadSha() { return row.head_sha; } },
      installationId: 1,
      repositoryId: 2
    }
  );
  assert.deepEqual(result, { status: "not-ready" });
  assert.equal(published, false);
});
