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
  nonce: "d".repeat(32),
  nonceExpiresAt: "2026-12-06T12:08:00.000Z",
  artifact
};

function fakePool({ nonceDuplicate = false, existing, updateRows = 1 } = {}) {
  const calls = [];
  let released = 0;
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes("INSERT INTO uci_cd_worker_nonces")) {
        return { rows: nonceDuplicate ? [] : [{ worker_id: values[0] }], rowCount: nonceDuplicate ? 0 : 1 };
      }
      if (sql.includes("SELECT lease_owner, terminal_state, artifact_sha256")) {
        return { rows: existing ? [existing] : [], rowCount: existing ? 1 : 0 };
      }
      if (sql.includes("UPDATE uci_cd_jobs")) return { rows: [], rowCount: updateRows };
      if (sql.includes("INSERT INTO uci_cd_quality_gate_artifacts")) return { rows: [], rowCount: 1 };
      if (sql.includes("INSERT INTO uci_cd_check_run_outbox")) return { rows: [], rowCount: 1 };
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

test("consumes nonce, completes lease and persists artifact in one transaction", async () => {
  const { PostgresJobLeaseStore } = await modulePromise;
  const pool = fakePool();
  const store = new PostgresJobLeaseStore(pool);
  assert.equal(await store.persistQualityGateArtifactAndCompleteWithNonce(input), "accepted");
  const sql = pool.calls.map(call => call.sql);
  assert.equal(sql[0], "BEGIN");
  assert.match(sql[1], /DELETE FROM uci_cd_worker_nonces/);
  assert.match(sql[2], /INSERT INTO uci_cd_worker_nonces/);
  assert.match(sql[2], /WHERE \$3::timestamptz > clock_timestamp\(\)/);
  assert.match(sql[3], /SELECT id FROM uci_cd_jobs WHERE id = \$1 FOR UPDATE/);
  assert.match(sql[4], /SELECT lease_owner, terminal_state, artifact_sha256/);
  assert.match(sql[5], /UPDATE uci_cd_jobs/);
  assert.match(sql[5], /lease_expires_at > clock_timestamp\(\)/);
  assert.match(sql[6], /INSERT INTO uci_cd_quality_gate_artifacts/);
  assert.match(sql[7], /INSERT INTO uci_cd_check_run_outbox/);
  assert.match(sql[7], /quality_gate_terminal/);
  assert.deepEqual(pool.calls[7].values, [input.jobId, JSON.stringify({ workerId: input.workerId, leaseGeneration: input.leaseGeneration })]);
  assert.equal(sql[8], "COMMIT");
  assert.equal(pool.released, 1);
});

test("rejects a replayed nonce and rolls back the transaction", async () => {
  const { PostgresJobLeaseStore } = await modulePromise;
  const pool = fakePool({ nonceDuplicate: true });
  const store = new PostgresJobLeaseStore(pool);
  assert.equal(await store.persistQualityGateArtifactAndCompleteWithNonce(input), "replay");
  assert.equal(pool.calls.at(-1).sql, "ROLLBACK");
  assert.equal(pool.calls.some(call => call.sql.includes("UPDATE uci_cd_jobs")), false);
});

test("rolls back nonce consumption when the lease is stale", async () => {
  const { PostgresJobLeaseStore } = await modulePromise;
  const pool = fakePool({ updateRows: 0 });
  const store = new PostgresJobLeaseStore(pool);
  assert.equal(await store.persistQualityGateArtifactAndCompleteWithNonce(input), "stale");
  assert.equal(pool.calls.at(-1).sql, "ROLLBACK");
  assert.equal(pool.calls.some(call => call.sql.includes("INSERT INTO uci_cd_quality_gate_artifacts")), false);
});

test("an exact artifact retry with a fresh nonce is idempotent", async () => {
  const { PostgresJobLeaseStore } = await modulePromise;
  const digest = createHash("sha256").update(JSON.stringify(artifact), "utf8").digest("hex");
  const pool = fakePool({ existing: {
    lease_owner: "worker-a",
    terminal_state: "success",
    artifact_sha256: digest
  }});
  const store = new PostgresJobLeaseStore(pool);
  assert.equal(await store.persistQualityGateArtifactAndCompleteWithNonce(input), "duplicate");
  assert.equal(pool.calls.at(-1).sql, "COMMIT");
  assert.equal(pool.calls.some(call => call.sql.includes("UPDATE uci_cd_jobs")), false);
  assert.equal(pool.calls.some(call => call.sql.includes("INSERT INTO uci_cd_worker_nonces")), true);
});

test("rejects expired nonce metadata before opening a database transaction", async () => {
  const { PostgresJobLeaseStore } = await modulePromise;
  const pool = fakePool();
  const store = new PostgresJobLeaseStore(pool);
  await assert.rejects(
    store.persistQualityGateArtifactAndCompleteWithNonce({ ...input, nonceExpiresAt: input.now }),
    /within one hour after now/
  );
  await assert.rejects(
    store.persistQualityGateArtifactAndCompleteWithNonce({
      ...input,
      nonceExpiresAt: "2026-12-07T13:03:01.000Z"
    }),
    /within one hour after now/
  );
  assert.equal(pool.calls.length, 0);
});
