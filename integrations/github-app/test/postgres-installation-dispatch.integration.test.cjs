const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, generateKeyPairSync } = require("node:crypto");
const { PostgresWorkerDispatcher } = require("../dist/worker-dispatcher.js");
const { PostgresInstallationRepositoryStore } = require("../dist/postgres-installation-repository-store.js");
const { PostgresJobLeaseStore } = require("../dist/lease-store.js");

const databaseUrl = process.env.DATABASE_URL;

test("PostgreSQL integration: installation-scoped dispatch and repository revocation", {
  skip: !databaseUrl && "DATABASE_URL is not configured"
}, async (t) => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: databaseUrl, max: 8 });
  const suffix = randomUUID();
  const installationA = 810000 + Math.floor(Math.random() * 100000);
  const installationB = installationA + 1;
  const repositoryA = "uci-install-a-" + suffix.slice(0, 8) + "/repo-a";
  const repositoryB = "uci-install-b-" + suffix.slice(0, 8) + "/repo-b";
  const repositoryIdA = 910000 + Math.floor(Math.random() * 100000);
  const repositoryIdB = repositoryIdA + 1;
  const headA = "a".repeat(40);
  const headB = "b".repeat(40);
  const jobIdA = repositoryA + ":1:" + headA;
  const jobIdB = repositoryB + ":2:" + headB;
  const workerA = "install-worker-a-" + suffix.slice(0, 8);
  const workerB = "install-worker-b-" + suffix.slice(0, 8);
  const { privateKey } = generateKeyPairSync("ed25519");
  const registry = new PostgresInstallationRepositoryStore(pool);
  const leases = new PostgresJobLeaseStore(pool);

  t.after(async () => {
    await pool.query("DELETE FROM uci_cd_jobs WHERE id = ANY($1::text[])", [[jobIdA, jobIdB]]);
    await pool.query(
      "DELETE FROM uci_cd_installation_repositories WHERE installation_id = ANY($1::bigint[])",
      [[installationA, installationB]]
    );
    await pool.end();
  });

  const migrationDir = path.join(__dirname, "../migrations");
  for (const file of [
    "001_orchestration.sql",
    "002_job_leases.sql",
    "003_worker_nonces.sql",
    "004_quality_gate_artifacts.sql",
    "005_execution_grants.sql",
    "006_check_run_outbox.sql",
    "007_check_run_outbox_claim_fencing.sql",
    "008_installation_repository_registry.sql",
    "009_installation_worker_dispatch_index.sql",
    "010_quality_gate_check_run_outbox.sql",
    "011_job_queued_check_run_outbox.sql",
    "012_job_running_check_run_outbox.sql",
    "013_job_cancelled_check_run_outbox.sql"
  ]) {
    await pool.query(fs.readFileSync(path.join(migrationDir, file), "utf8"));
  }

  await registry.activate({
    installationId: installationA,
    repositoryId: repositoryIdA,
    repositoryFullName: repositoryA,
    updatedAt: new Date().toISOString()
  });
  await registry.activate({
    installationId: installationB,
    repositoryId: repositoryIdB,
    repositoryFullName: repositoryB,
    updatedAt: new Date().toISOString()
  });

  await pool.query(
    `INSERT INTO uci_cd_jobs
     (id, repository, pull_request_number, head_sha, state, created_at, updated_at)
     VALUES ($1, $2, 1, $3, 'queued', NOW(), NOW()),
            ($4, $5, 2, $6, 'queued', NOW(), NOW())`,
    [jobIdA, repositoryA, headA, jobIdB, repositoryB, headB]
  );

  const dispatcherA = new PostgresWorkerDispatcher(pool, {
    workerId: workerA,
    installationId: installationA,
    keyId: "integration-key-a",
    privateKey,
    policy: { profile: "strict" },
    allowedCapabilities: ["lint"],
    leaseDurationSeconds: 180,
    grantTtlSeconds: 120
  });
  const dispatcherB = new PostgresWorkerDispatcher(pool, {
    workerId: workerB,
    installationId: installationB,
    keyId: "integration-key-b",
    privateKey,
    policy: { profile: "strict" },
    allowedCapabilities: ["lint"],
    leaseDurationSeconds: 180,
    grantTtlSeconds: 120
  });

  const claimedA = await dispatcherA.dispatchNext();
  assert.ok(claimedA);
  assert.equal(claimedA.job.id, jobIdA);
  assert.equal(await dispatcherA.dispatchNext(), undefined,
    "installation A must not claim installation B's queued job");

  const claimedB = await dispatcherB.dispatchNext();
  assert.ok(claimedB);
  assert.equal(claimedB.job.id, jobIdB);

  await registry.deactivate(installationA, [repositoryIdA], new Date().toISOString());

  assert.equal(await registry.isActive({
    installationId: installationA,
    repositoryId: repositoryIdA,
    repositoryFullName: repositoryA
  }), false);
  assert.equal(await registry.isActive({
    installationId: installationB,
    repositoryId: repositoryIdB,
    repositoryFullName: repositoryB
  }), true);

  const revoked = await pool.query(
    "SELECT revoked_at, consumed_at FROM uci_cd_execution_grants WHERE job_id = $1",
    [jobIdA]
  );
  assert.equal(revoked.rowCount, 1);
  assert.ok(revoked.rows[0].revoked_at);
  assert.equal(revoked.rows[0].consumed_at, null);

  const rowA = await pool.query(
    "SELECT state, lease_owner, lease_expires_at FROM uci_cd_jobs WHERE id = $1",
    [jobIdA]
  );
  assert.equal(rowA.rows[0].state, "cancelled");
  assert.equal(rowA.rows[0].lease_owner, null);
  assert.equal(rowA.rows[0].lease_expires_at, null);

  assert.equal(await leases.renewJobLease({
    jobId: jobIdA,
    workerId: workerA,
    leaseGeneration: claimedA.job.leaseGeneration,
    now: new Date().toISOString(),
    leaseDurationSeconds: 60
  }), false, "a worker for a removed repository must lose its lease");

  assert.equal(await leases.renewJobLease({
    jobId: jobIdB,
    workerId: workerB,
    leaseGeneration: claimedB.job.leaseGeneration,
    now: new Date().toISOString(),
    leaseDurationSeconds: 60
  }), true, "an unrelated installation must continue normally");
});
