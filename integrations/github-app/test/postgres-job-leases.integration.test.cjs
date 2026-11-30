const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { PostgresJobLeaseStore } = require("../dist/lease-store.js");

const databaseUrl = process.env.DATABASE_URL;

test("PostgreSQL integration: worker leases, fencing and retry limit", {
  skip: !databaseUrl && "DATABASE_URL is not configured"
}, async (t) => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: databaseUrl, max: 12 });
  const suffix = randomUUID();
  const repository = "lease-integration/" + suffix;
  const createdIds = [];
  t.after(async () => {
    if (createdIds.length) {
      await pool.query("DELETE FROM uci_cd_jobs WHERE id = ANY($1::text[])", [createdIds]);
    }
    await pool.end();
  });

  const migrationDir = path.join(__dirname, "../migrations");
  await pool.query(fs.readFileSync(path.join(migrationDir, "001_orchestration.sql"), "utf8"));
  await pool.query(fs.readFileSync(path.join(migrationDir, "002_job_leases.sql"), "utf8"));
  await pool.query(fs.readFileSync(path.join(migrationDir, "003_check_run_reconciliation.sql"), "utf8"));
  const legacyId = repository + ":legacy:" + "f".repeat(40);
  createdIds.push(legacyId);
  await pool.query(
    `INSERT INTO uci_cd_jobs
     (id, repository, pull_request_number, head_sha, state, created_at, updated_at)
     VALUES ($1, $2, 99, $3, 'queued', NOW(), NOW())`,
    [legacyId, repository, "f".repeat(40)]
  );
  await pool.query(fs.readFileSync(path.join(migrationDir, "004_installation_scoped_jobs.sql"), "utf8"));
  await pool.query(fs.readFileSync(path.join(migrationDir, "004_installation_scoped_jobs.sql"), "utf8"));
  const legacy = await pool.query(
    "SELECT state, last_error_code FROM uci_cd_jobs WHERE id = $1", [legacyId]
  );
  assert.equal(legacy.rows[0].state, "failure");
  assert.equal(legacy.rows[0].last_error_code, "installation_identity_missing");

  const store = new PostgresJobLeaseStore(pool);
  const sha = "a".repeat(40);
  const insertJob = async (suffix, createdAt) => {
    const id = "123:456:" + repository + ":" + suffix + ":" + sha;
    createdIds.push(id);
    await pool.query(
      `INSERT INTO uci_cd_jobs
       (id, installation_id, repository_id, repository, pull_request_number, head_sha, state, created_at, updated_at)
       VALUES ($1, 123, 456, $2, $3, $4, 'queued', $5, $5)`,
      [id, repository, Number(suffix), sha, createdAt]
    );
    return id;
  };

  await t.test("claims a queued job and assigns a monotonically increasing fence", async () => {
    const id = await insertJob("1", "2026-11-29T10:00:00.000Z");
    const claim = await store.claimNextQueuedJob({
      workerId: "worker-a",
      now: "2026-11-29T10:01:00.000Z",
      leaseDurationSeconds: 60,
      maxAttempts: 3
    });
    assert.equal(claim.id, id);
    assert.equal(claim.state, "running");
    assert.equal(claim.installationId, 123);
    assert.equal(claim.repositoryId, 456);
    assert.equal(claim.leaseOwner, "worker-a");
    assert.equal(claim.leaseGeneration, 1);
    assert.equal(claim.attemptCount, 1);
    assert.equal(await store.completeJob({
      jobId: id,
      workerId: "worker-a",
      leaseGeneration: claim.leaseGeneration,
      now: "2026-11-29T10:01:01.000Z",
      state: "success"
    }), true);
  });

  await t.test("expired lease is reclaimed and stale worker is fenced out", async () => {
    const id = await insertJob("2", "2026-11-29T10:02:00.000Z");
    const first = await store.claimNextQueuedJob({
      workerId: "worker-old",
      now: "2026-11-29T10:03:00.000Z",
      leaseDurationSeconds: 5,
      maxAttempts: 3
    });
    assert.equal(first.id, id);

    const second = await store.claimNextQueuedJob({
      workerId: "worker-new",
      now: "2026-11-29T10:03:06.000Z",
      leaseDurationSeconds: 30,
      maxAttempts: 3
    });
    assert.equal(second.id, id);
    assert.equal(second.leaseGeneration, first.leaseGeneration + 1);
    assert.equal(second.attemptCount, 2);

    assert.equal(await store.renewJobLease({
      jobId: id,
      workerId: "worker-old",
      leaseGeneration: first.leaseGeneration,
      now: "2026-11-29T10:03:07.000Z",
      leaseDurationSeconds: 30
    }), false);
    assert.equal(await store.completeJob({
      jobId: id,
      workerId: "worker-old",
      leaseGeneration: first.leaseGeneration,
      now: "2026-11-29T10:03:07.000Z",
      state: "success"
    }), false);
    assert.equal(await store.completeJob({
      jobId: id,
      workerId: "worker-new",
      leaseGeneration: second.leaseGeneration,
      now: "2026-11-29T10:03:08.000Z",
      state: "success"
    }), true);
  });

  await t.test("retry limit makes an expired job terminal", async () => {
    const id = await insertJob("3", "2026-11-29T10:04:00.000Z");
    const first = await store.claimNextQueuedJob({
      workerId: "worker-one",
      now: "2026-11-29T10:05:00.000Z",
      leaseDurationSeconds: 5,
      maxAttempts: 2
    });
    assert.equal(first.id, id);

    const second = await store.claimNextQueuedJob({
      workerId: "worker-two",
      now: "2026-11-29T10:05:06.000Z",
      leaseDurationSeconds: 5,
      maxAttempts: 2
    });
    assert.equal(second.id, id);
    assert.equal(second.attemptCount, 2);

    const none = await store.claimNextQueuedJob({
      workerId: "worker-three",
      now: "2026-11-29T10:05:12.000Z",
      leaseDurationSeconds: 5,
      maxAttempts: 2
    });
    assert.equal(none, undefined);

    const row = await pool.query(
      "SELECT state, lease_owner, lease_expires_at, last_error_code FROM uci_cd_jobs WHERE id = $1",
      [id]
    );
    assert.equal(row.rows[0].state, "failure");
    assert.equal(row.rows[0].lease_owner, null);
    assert.equal(row.rows[0].lease_expires_at, null);
    assert.equal(row.rows[0].last_error_code, "lease_expired");
  });

  await t.test("competing workers do not claim the same active job", async () => {
    const idA = await insertJob("4", "2026-11-29T10:06:00.000Z");
    const idB = await insertJob("5", "2026-11-29T10:06:01.000Z");
    const results = await Promise.all([
      store.claimNextQueuedJob({
        workerId: "parallel-a",
        now: "2026-11-29T10:07:00.000Z",
        leaseDurationSeconds: 60,
        maxAttempts: 3
      }),
      store.claimNextQueuedJob({
        workerId: "parallel-b",
        now: "2026-11-29T10:07:00.000Z",
        leaseDurationSeconds: 60,
        maxAttempts: 3
      })
    ]);
    assert.deepEqual(new Set(results.map((job) => job.id)), new Set([idA, idB]));
  });
});
