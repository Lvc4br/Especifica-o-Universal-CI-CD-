const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { PostgresJobLeaseStore } = require("../dist/lease-store.js");

const databaseUrl = process.env.DATABASE_URL;

test("PostgreSQL integration: trusted artifact and terminal lease commit atomically", {
  skip: !databaseUrl && "DATABASE_URL is not configured"
}, async (t) => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  const suffix = randomUUID();
  const repository = "artifact-integration/" + suffix;
  const workerId = "artifact-worker-" + suffix;
  const sha = "d".repeat(40);
  const jobId = repository + ":7:" + sha;
  t.after(async () => {
    await pool.query("DELETE FROM uci_cd_jobs WHERE id = $1", [jobId]);
    await pool.query("DELETE FROM uci_cd_worker_nonces WHERE worker_id = $1", [workerId]);
    await pool.end();
  });

  const migrationDir = path.join(__dirname, "../migrations");
  for (const file of [
    "001_orchestration.sql",
    "002_job_leases.sql",
    "003_worker_nonces.sql",
    "004_quality_gate_artifacts.sql",
    "006_check_run_outbox.sql",
    "007_check_run_outbox_claim_fencing.sql",
    "010_quality_gate_check_run_outbox.sql",
    "011_job_queued_check_run_outbox.sql",
    "012_job_running_check_run_outbox.sql",
    "013_job_cancelled_check_run_outbox.sql"
  ]) {
    await pool.query(fs.readFileSync(path.join(migrationDir, file), "utf8"));
  }

  await pool.query(
    `INSERT INTO uci_cd_jobs
     (id, repository, pull_request_number, head_sha, state, created_at, updated_at)
     VALUES ($1, $2, 7, $3, 'queued', NOW(), NOW())`,
    [jobId, repository, sha]
  );

  const store = new PostgresJobLeaseStore(pool);
  const claim = await store.claimNextQueuedJob({
    workerId: workerId,
    now: new Date().toISOString(),
    leaseDurationSeconds: 120,
    maxAttempts: 2
  });
  assert.equal(claim.id, jobId);

  const now = new Date().toISOString();
  const artifact = {
    schemaVersion: "1.0",
    provenance: {
      jobId,
      repository,
      pullRequestNumber: 7,
      headSha: sha,
      leaseOwner: workerId,
      leaseGeneration: claim.leaseGeneration,
      runId: "e".repeat(32),
      producedAt: now
    },
    gate: {
      validPolicy: true,
      passed: true,
      evaluatedAt: now,
      counts: { error: 0, warning: 0, info: 0, hint: 0 },
      suppressedCount: 0,
      invalidDiagnosticIndexes: [],
      blockingFindings: [],
      issues: []
    },
    diagnostics: []
  };
  const completion = {
    jobId,
    workerId: workerId,
    leaseGeneration: claim.leaseGeneration,
    now,
    state: "success",
    nonce: randomUUID().replaceAll("-", ""),
    nonceExpiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    artifact
  };

  await t.test("persists artifact and terminal state in one transaction", async () => {
    assert.equal(await store.persistQualityGateArtifactAndCompleteWithNonce(completion), "accepted");
    const job = await pool.query("SELECT state, lease_owner, lease_expires_at FROM uci_cd_jobs WHERE id = $1", [jobId]);
    const saved = await pool.query(
      "SELECT lease_owner, lease_generation, terminal_state, artifact FROM uci_cd_quality_gate_artifacts WHERE job_id = $1",
      [jobId]
    );
    assert.equal(job.rows[0].state, "success");
    assert.equal(job.rows[0].lease_owner, null);
    assert.equal(job.rows[0].lease_expires_at, null);
    assert.equal(saved.rowCount, 1);
    assert.equal(saved.rows[0].lease_owner, workerId);
    assert.equal(Number(saved.rows[0].lease_generation), claim.leaseGeneration);
    assert.equal(saved.rows[0].terminal_state, "success");
    assert.deepEqual(saved.rows[0].artifact, artifact);
    const outbox = await pool.query(
      "SELECT event_type, payload FROM uci_cd_check_run_outbox WHERE job_id = $1",
      [jobId]
    );
    assert.equal(outbox.rowCount, 1);
    assert.equal(outbox.rows[0].event_type, "quality_gate_terminal");
    assert.deepEqual(outbox.rows[0].payload, {
      workerId,
      leaseGeneration: claim.leaseGeneration
    });
    const nonce = await pool.query(
      "SELECT worker_id, nonce FROM uci_cd_worker_nonces WHERE worker_id = $1 AND nonce = $2",
      [completion.workerId, completion.nonce]
    );
    assert.equal(nonce.rowCount, 1);
  });

  await t.test("retries the same artifact idempotently", async () => {
    assert.equal(await store.persistQualityGateArtifactAndCompleteWithNonce(completion), "replay");
    const retry = {
      ...completion,
      nonce: randomUUID().replaceAll("-", "")
    };
    assert.equal(await store.persistQualityGateArtifactAndCompleteWithNonce(retry), "duplicate");
    const nonces = await pool.query(
      "SELECT nonce FROM uci_cd_worker_nonces WHERE worker_id = $1",
      [completion.workerId]
    );
    assert.equal(nonces.rowCount, 2);
  });

  await t.test("rejects a conflicting artifact for the same fenced attempt", async () => {
    const conflict = {
      ...completion,
      artifact: {
        ...artifact,
        provenance: { ...artifact.provenance, runId: "f".repeat(32) }
      }
    };
    await assert.rejects(
      store.persistQualityGateArtifactAndCompleteWithNonce({
        ...completion,
        nonce: randomUUID().replaceAll("-", ""),
        artifact: conflict.artifact
      }),
      /different artifact is already committed/
    );
    const nonces = await pool.query(
      "SELECT nonce FROM uci_cd_worker_nonces WHERE worker_id = $1",
      [completion.workerId]
    );
    assert.equal(nonces.rowCount, 2, "conflicting artifact must roll back nonce consumption");
  });
});
