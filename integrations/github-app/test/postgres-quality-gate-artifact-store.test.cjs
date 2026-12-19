const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const modulePromise = import("../dist/lease-store.js");

const artifact = {
  schemaVersion: "1.0",
  provenance: {
    jobId: "owner/repo:7:" + "a".repeat(40),
    repository: "owner/repo",
    pullRequestNumber: 7,
    headSha: "a".repeat(40),
    leaseOwner: "worker-a",
    leaseGeneration: 2,
    runId: "b".repeat(32),
    producedAt: "2026-12-06T12:02:00.000Z"
  },
  gate: {
    validPolicy: true,
    passed: true,
    evaluatedAt: "2026-12-06T12:02:00.000Z",
    counts: { error: 0, warning: 0, info: 0, hint: 0 },
    suppressedCount: 0,
    invalidDiagnosticIndexes: [],
    blockingFindings: [],
    issues: []
  },
  diagnostics: []
};
const input = {
  jobId: artifact.provenance.jobId,
  workerId: "worker-a",
  leaseGeneration: 2,
  now: "2026-12-06T12:03:00.000Z",
  state: "success",
  artifact
};

function fakePool({ existing, updateRows = 1, failInsert = false } = {}) {
  const calls = [];
  let released = 0;
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes("SELECT lease_owner, terminal_state, artifact_sha256")) {
        return { rows: existing ? [existing] : [], rowCount: existing ? 1 : 0 };
      }
      if (sql.includes("UPDATE uci_cd_jobs")) {
        return { rows: [], rowCount: updateRows };
      }
      if (sql.includes("INSERT INTO uci_cd_quality_gate_artifacts")) {
        if (failInsert) throw new Error("artifact persistence failed");
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() { released += 1; }
  };
  return {
    calls,
    get released() { return released; },
    async connect() { return client; }
  };
}

test("atomically completes the active lease and persists its artifact", async () => {
  const { PostgresJobLeaseStore } = await modulePromise;
  const pool = fakePool();
  const store = new PostgresJobLeaseStore(pool);
  assert.equal(await store.persistQualityGateArtifactAndComplete(input), "accepted");
  const sql = pool.calls.map(call => call.sql);
  assert.equal(sql[0], "BEGIN");
  assert.match(sql[1], /FOR UPDATE/);
  assert.match(sql[2], /lease_expires_at > clock_timestamp\(\)/);
  assert.match(sql[3], /INSERT INTO uci_cd_quality_gate_artifacts/);
  assert.match(sql[4], /INSERT INTO uci_cd_check_run_outbox/);
  assert.equal(sql[5], "COMMIT");
  assert.equal(pool.released, 1);
});

test("returns stale without persisting when the lease is expired or fenced", async () => {
  const { PostgresJobLeaseStore } = await modulePromise;
  const pool = fakePool({ updateRows: 0 });
  const store = new PostgresJobLeaseStore(pool);
  assert.equal(await store.persistQualityGateArtifactAndComplete(input), "stale");
  assert.equal(pool.calls.at(-1).sql, "ROLLBACK");
  assert.equal(pool.calls.some(call => call.sql.includes("INSERT INTO uci_cd_quality_gate_artifacts")), false);
});

test("accepts an exact retry as duplicate without mutating the completed job", async () => {
  const { PostgresJobLeaseStore } = await modulePromise;
  const digest = createHash("sha256").update(JSON.stringify(artifact), "utf8").digest("hex");
  const pool = fakePool({ existing: {
    lease_owner: "worker-a",
    terminal_state: "success",
    artifact_sha256: digest
  }});
  const store = new PostgresJobLeaseStore(pool);
  assert.equal(await store.persistQualityGateArtifactAndComplete(input), "duplicate");
  assert.equal(pool.calls.at(-1).sql, "COMMIT");
  assert.equal(pool.calls.some(call => call.sql.includes("UPDATE uci_cd_jobs")), false);
});

test("rejects a conflicting artifact for an already committed lease", async () => {
  const { PostgresJobLeaseStore } = await modulePromise;
  const pool = fakePool({ existing: {
    lease_owner: "worker-a",
    terminal_state: "success",
    artifact_sha256: "c".repeat(64)
  }});
  const store = new PostgresJobLeaseStore(pool);
  await assert.rejects(store.persistQualityGateArtifactAndComplete(input), /different artifact is already committed/);
  assert.equal(pool.calls.at(-1).sql, "ROLLBACK");
});

test("rolls back the terminal transition when artifact insertion fails", async () => {
  const { PostgresJobLeaseStore } = await modulePromise;
  const pool = fakePool({ failInsert: true });
  const store = new PostgresJobLeaseStore(pool);
  await assert.rejects(store.persistQualityGateArtifactAndComplete(input), /artifact persistence failed/);
  assert.equal(pool.calls.at(-1).sql, "ROLLBACK");
  assert.equal(pool.released, 1);
});

test("rejects mismatched provenance before opening a transaction", async () => {
  const { PostgresJobLeaseStore } = await modulePromise;
  const pool = fakePool();
  const store = new PostgresJobLeaseStore(pool);
  const wrong = { ...input, artifact: {
    ...artifact,
    provenance: { ...artifact.provenance, leaseGeneration: 1 }
  }};
  await assert.rejects(store.persistQualityGateArtifactAndComplete(wrong), /provenance and gate decision/);
  assert.equal(pool.calls.length, 0);
});
