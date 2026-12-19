const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, generateKeyPairSync } = require("node:crypto");
const { PostgresJobLeaseStore } = require("../dist/lease-store.js");
const {
  issueDurableExecutionGrant,
  consumeDurableExecutionGrant,
  revokeDurableExecutionGrant,
  PostgresExecutionGrantStore
} = require("../dist/execution-grant-service.js");

const databaseUrl = process.env.DATABASE_URL;

test("PostgreSQL integration: execution grants are lease-bound, durable and one-time", {
  skip: !databaseUrl && "DATABASE_URL is not configured"
}, async (t) => {
  const { Pool } = require("pg");
  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  const suffix = randomUUID();
  const repository = "grant-integration/" + suffix;
  const workerId = "grant-worker-" + suffix;
  const headSha = "a".repeat(40);
  const jobId = repository + ":11:" + headSha;
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const keyId = "integration-test-key";
  const persistence = new PostgresExecutionGrantStore(pool);
  const leaseStore = new PostgresJobLeaseStore(pool);
  const resolvePublicKey = async id => id === keyId ? publicKey : undefined;
  const serviceOptions = { persistence, resolvePublicKey };
  t.after(async () => {
    await pool.query("DELETE FROM uci_cd_jobs WHERE repository = $1", [repository]);
    await pool.end();
  });

  const migrationDir = path.join(__dirname, "../migrations");
  for (const file of [
    "001_orchestration.sql", "002_job_leases.sql", "003_worker_nonces.sql",
    "004_quality_gate_artifacts.sql", "005_execution_grants.sql"
  ]) {
    await pool.query(fs.readFileSync(path.join(migrationDir, file), "utf8"));
  }
  await pool.query(
    `INSERT INTO uci_cd_jobs
     (id, repository, pull_request_number, head_sha, state, created_at, updated_at)
     VALUES ($1, $2, 11, $3, 'queued', NOW(), NOW())`,
    [jobId, repository, headSha]
  );
  const lease = await leaseStore.claimNextQueuedJob({
    workerId, now: new Date().toISOString(), leaseDurationSeconds: 180, maxAttempts: 2
  });
  assert.ok(lease);

  const issueInput = {
    workerId, jobId, repository, pullRequestNumber: 11,
    headSha, leaseGeneration: lease.leaseGeneration,
    keyId, privateKey,
    policy: { capabilities: ["lint", "test"], timeoutSeconds: 600 },
    allowedCapabilities: ["lint", "test"],
    ttlSeconds: 300
  };

  await t.test("stores only the digest and consumes a grant exactly once", async () => {
    const issued = await issueDurableExecutionGrant(issueInput, serviceOptions);
    assert.ok(issued);
    const leaseWindow = await pool.query(
      "SELECT lease_expires_at FROM uci_cd_jobs WHERE id = $1",
      [jobId]
    );
    assert.equal(Date.parse(issued.claims.expiresAt) <= Date.parse(leaseWindow.rows[0].lease_expires_at.toISOString()), true);
    const stored = await pool.query(
      "SELECT token_sha256, consumed_at FROM uci_cd_execution_grants WHERE grant_id = $1",
      [issued.claims.grantId]
    );
    assert.equal(stored.rowCount, 1);
    assert.equal(stored.rows[0].token_sha256,
      require("node:crypto").createHash("sha256").update(issued.token).digest("hex"));
    const first = await consumeDurableExecutionGrant(issued.token, serviceOptions);
    assert.equal(first.accepted, true);
    const row = await pool.query(
      "SELECT consumed_at FROM uci_cd_execution_grants WHERE grant_id = $1",
      [issued.claims.grantId]
    );
    assert.ok(row.rows[0].consumed_at);
    const second = await consumeDurableExecutionGrant(issued.token, serviceOptions);
    assert.equal(second.accepted, false);
  });

  await t.test("revokes an unused grant", async () => {
    const issued = await issueDurableExecutionGrant(issueInput, serviceOptions);
    assert.ok(issued);
    assert.equal(await revokeDurableExecutionGrant(issued.claims.grantId, persistence, workerId), true);
    const stored = await pool.query(
      "SELECT revoked_at FROM uci_cd_execution_grants WHERE grant_id = $1",
      [issued.claims.grantId]
    );
    assert.ok(stored.rows[0].revoked_at);
    assert.equal(await revokeDurableExecutionGrant(issued.claims.grantId, persistence, workerId), false);
  });

  await t.test("does not issue or consume after lease expiry", async () => {
    const staleJobId = jobId + ":stale";
    const staleSha = "b".repeat(40);
    await pool.query(
      `INSERT INTO uci_cd_jobs
       (id, repository, pull_request_number, head_sha, state, created_at, updated_at)
       VALUES ($1, $2, 12, $3, 'queued', NOW(), NOW())`,
      [staleJobId, repository, staleSha]
    );
    const staleLease = await leaseStore.claimNextQueuedJob({
      workerId, now: new Date().toISOString(), leaseDurationSeconds: 180, maxAttempts: 2
    });
    assert.ok(staleLease);
    const staleInput = {
      ...issueInput, jobId: staleJobId, pullRequestNumber: 12,
      headSha: staleSha, leaseGeneration: staleLease.leaseGeneration
    };
    const issued = await issueDurableExecutionGrant(staleInput, serviceOptions);
    assert.ok(issued);
    await pool.query(
      "UPDATE uci_cd_jobs SET lease_expires_at = NOW() - INTERVAL '1 second' WHERE id = $1",
      [staleJobId]
    );
    const result = await consumeDurableExecutionGrant(issued.token, serviceOptions);
    assert.equal(result.accepted, false);
    assert.equal(result.reason, "stale");
    await pool.query("DELETE FROM uci_cd_jobs WHERE id = $1", [staleJobId]);
  });
});
