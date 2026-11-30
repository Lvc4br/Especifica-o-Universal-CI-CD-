const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { PostgresTerminalCheckRunReconciliationStore } = require("../dist/terminal-check-run-reconciliation-store.js");

const databaseUrl = process.env.DATABASE_URL;

test("PostgreSQL integration: terminal Check Run reconciliation and durable retry schedule", {
  skip: !databaseUrl && "DATABASE_URL is not configured"
}, async (t) => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const suffix = randomUUID();
  const repository = "reconcile-integration/" + suffix;
  const installationId = 11;
  const repositoryId = 22;
  const jobId = installationId + ":" + repositoryId + ":" + repository + ":7:" + "a".repeat(40);
  t.after(async () => {
    await pool.query("DELETE FROM uci_cd_jobs WHERE repository = $1", [repository]);
    await pool.end();
  });

  const migrationDir = path.join(__dirname, "../migrations");
  await pool.query(fs.readFileSync(path.join(migrationDir, "001_orchestration.sql"), "utf8"));
  await pool.query(fs.readFileSync(path.join(migrationDir, "002_job_leases.sql"), "utf8"));
  await pool.query(fs.readFileSync(path.join(migrationDir, "003_check_run_reconciliation.sql"), "utf8"));
  await pool.query(fs.readFileSync(path.join(migrationDir, "004_installation_scoped_jobs.sql"), "utf8"));

  const createdAt = "2026-11-29T20:00:00.000Z";
  await pool.query(
    `INSERT INTO uci_cd_jobs
       (id, installation_id, repository_id, repository, pull_request_number, head_sha, state, lease_generation,
        check_run_id, created_at, updated_at)
     VALUES ($1, $2, $3, $4, 7, $5, 'success', 1, 42, $6, $6)`,
    [jobId, installationId, repositoryId, repository, "a".repeat(40), createdAt]
  );

  const store = new PostgresTerminalCheckRunReconciliationStore(pool);
  await t.test("finds a terminal job that has not published its Check Run", async () => {
    const pending = await store.listPendingTerminalJobs(10, "2026-11-29T20:01:00.000Z");
    const job = pending.find(item => item.id === jobId);
    assert.ok(job);
    assert.equal(job.state, "success");
    assert.equal(job.installationId, 11);
    assert.equal(job.repositoryId, 22);
    assert.equal(job.checkRunId, 42);
    assert.equal(job.reconciliationAttempts, 0);
  });

  await t.test("persists retry attempts and excludes a job until its retry time", async () => {
    assert.equal(await store.recordTerminalCheckRunFailure({
      jobId,
      failedAt: "2026-11-29T20:01:00.000Z",
      nextRetryAt: "2026-11-29T20:01:10.000Z",
      errorCode: "terminal_check_run_reconcile_failed"
    }), true);

    const tooEarly = await store.listPendingTerminalJobs(10, "2026-11-29T20:01:09.000Z");
    assert.equal(tooEarly.some(item => item.id === jobId), false);

    const due = await store.listPendingTerminalJobs(10, "2026-11-29T20:01:10.000Z");
    const retried = due.find(item => item.id === jobId);
    assert.ok(retried);
    assert.equal(retried.reconciliationAttempts, 1);
  });

  await t.test("marks only the matching Check Run ID as published", async () => {
    assert.equal(await store.markTerminalCheckRunPublished({
      jobId,
      checkRunId: 999,
      publishedAt: "2026-11-29T20:02:00.000Z"
    }), false);
    assert.equal(await store.markTerminalCheckRunPublished({
      jobId,
      checkRunId: 42,
      publishedAt: "2026-11-29T20:02:00.000Z"
    }), true);
    const pending = await store.listPendingTerminalJobs(10, "2026-11-29T20:03:00.000Z");
    assert.equal(pending.some(item => item.id === jobId), false);

    const persisted = await pool.query(
      "SELECT check_run_published_at, check_run_reconcile_next_at, check_run_reconcile_last_error FROM uci_cd_jobs WHERE id = $1",
      [jobId]
    );
    assert.ok(persisted.rows[0].check_run_published_at);
    assert.equal(persisted.rows[0].check_run_reconcile_next_at, null);
    assert.equal(persisted.rows[0].check_run_reconcile_last_error, null);
  });
});
