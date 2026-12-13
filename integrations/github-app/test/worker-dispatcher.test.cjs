const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const dispatcherPromise = import("../dist/worker-dispatcher.js");
const grantPromise = import("../dist/execution-grant.js");

const now = Date.parse("2026-12-08T12:00:00.000Z");
const jobRow = {
  id: "owner/repo:7:" + "a".repeat(40),
  repository: "owner/repo",
  pull_request_number: 7,
  head_sha: "a".repeat(40),
  check_run_id: null,
  created_at: new Date(now - 1000).toISOString(),
  updated_at: new Date(now).toISOString(),
  database_now: new Date(now).toISOString(),
  lease_expires_at: new Date(now + 50_000).toISOString(),
  lease_generation: 3,
  attempt_count: 1
};

function fakePool({ noJob = false, failGrantInsert = false, leaseExpiresAt = jobRow.lease_expires_at } = {}) {
  const statements = [];
  const client = {
    async query(sql, values = []) {
      statements.push({ sql, values });
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
        return { rows: [], rowCount: null };
      }
      if (sql.includes("RETURNING job.*")) {
        return { rows: noJob ? [] : [{ ...jobRow, lease_expires_at: leaseExpiresAt }], rowCount: noJob ? 0 : 1 };
      }
      if (sql.includes("INSERT INTO uci_cd_execution_grants")) {
        if (failGrantInsert) throw new Error("grant insert failed");
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() { statements.push({ sql: "RELEASE", values: [] }); }
  };
  return { statements, pool: { connect: async () => client } };
}

function config(privateKey) {
  return {
    workerId: "worker-1",
    installationId: 11,
    keyId: "control-plane-key-1",
    privateKey,
    policy: { capabilities: ["lint", "test"] },
    allowedCapabilities: ["lint", "test"],
    now: () => Date.parse("1999-01-01T00:00:00.000Z")
  };
}

test("atomically claims a job and persists its signed grant before commit", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const { PostgresWorkerDispatcher } = await dispatcherPromise;
  const { verifyExecutionGrant } = await grantPromise;
  const { pool, statements } = fakePool();
  const dispatcher = new PostgresWorkerDispatcher(pool, config(privateKey));
  const result = await dispatcher.dispatchNext();

  assert.ok(result);
  assert.equal(result.job.id, jobRow.id);
  assert.equal(result.job.leaseGeneration, 3);
  assert.equal(result.serverTimeAnchor.serverNow, jobRow.database_now);
  assert.equal(Number.isFinite(result.serverTimeAnchor.monotonicNow), true);
  assert.equal(result.grant.workerId, "worker-1");
  assert.equal(result.grant.jobId, jobRow.id);
  assert.equal(result.grant.issuedAt, jobRow.database_now);
  assert.equal(result.grant.expiresAt, jobRow.lease_expires_at);
  assert.equal(Date.parse(result.grant.expiresAt) - Date.parse(result.grant.issuedAt), 50_000);
  const verified = await verifyExecutionGrant(result.grantToken, {
    resolvePublicKey: async keyId => keyId === "control-plane-key-1" ? publicKey : undefined,
    expected: {
      workerId: "worker-1",
      jobId: jobRow.id,
      repository: "owner/repo",
      pullRequestNumber: 7,
      headSha: "a".repeat(40),
      leaseGeneration: 3,
      policySha256: result.grant.policySha256,
      allowedCapabilities: ["lint", "test"]
    },
    now: () => now
  });
  assert.equal(verified.valid, true);

  const claimIndex = statements.findIndex(x => x.sql.includes("RETURNING job.*"));
  const grantIndex = statements.findIndex(x => x.sql.includes("INSERT INTO uci_cd_execution_grants"));
  const commitIndex = statements.findIndex(x => x.sql === "COMMIT");
  assert.ok(claimIndex >= 0 && grantIndex > claimIndex && commitIndex > grantIndex);
  assert.equal(statements.some(x => x.sql === "ROLLBACK"), false);
});

test("does not issue a grant when the queue is empty", async () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const { PostgresWorkerDispatcher } = await dispatcherPromise;
  const { pool, statements } = fakePool({ noJob: true });
  const result = await new PostgresWorkerDispatcher(pool, config(privateKey)).dispatchNext();
  assert.equal(result, undefined);
  assert.equal(statements.some(x => x.sql.includes("INSERT INTO uci_cd_execution_grants")), false);
  assert.ok(statements.some(x => x.sql === "COMMIT"));
});

test("rolls back the lease claim if durable grant persistence fails", async () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const { PostgresWorkerDispatcher } = await dispatcherPromise;
  const { pool, statements } = fakePool({ failGrantInsert: true });
  const dispatcher = new PostgresWorkerDispatcher(pool, config(privateKey));
  await assert.rejects(() => dispatcher.dispatchNext(), /grant insert failed/);
  assert.ok(statements.some(x => x.sql === "ROLLBACK"));
  assert.equal(statements.some(x => x.sql === "COMMIT"), false);
});

test("rejects unsafe dispatcher configuration", async () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const { PostgresWorkerDispatcher } = await dispatcherPromise;
  const { pool } = fakePool();
  assert.throws(() => new PostgresWorkerDispatcher(pool, {
    ...config(privateKey), installationId: 0
  }), /installationId must be a positive safe integer/);
  assert.throws(() => new PostgresWorkerDispatcher(pool, {
    ...config(privateKey), allowedCapabilities: ["delivery"]
  }), /allowlisted/);
  assert.throws(() => new PostgresWorkerDispatcher(pool, {
    ...config(privateKey), leaseDurationSeconds: 1
  }), /outside its allowed bounds/);
  assert.throws(() => new PostgresWorkerDispatcher(pool, {
    ...config(privateKey), leaseDurationSeconds: 60, grantTtlSeconds: 120
  }), /must not exceed the initial lease duration/);
});

test("enforces the retry budget before reclaiming expired leases", async () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const { PostgresWorkerDispatcher } = await dispatcherPromise;
  const { pool, statements } = fakePool({ noJob: true });
  const dispatcher = new PostgresWorkerDispatcher(pool, {
    ...config(privateKey),
    maxAttempts: 4
  });

  await dispatcher.dispatchNext();

  const exhaustion = statements.find(x =>
    x.sql.includes("SET state = 'failure'") &&
    x.sql.includes("lease_expires_at <= clock_timestamp()")
  );
  const claim = statements.find(x => x.sql.includes("WITH candidate AS"));
  assert.ok(exhaustion, "expired jobs at the retry limit are terminalized");
  assert.ok(exhaustion.sql.includes("INSERT INTO uci_cd_check_run_outbox"));
  assert.ok(exhaustion.sql.includes("ON CONFLICT (job_id, event_type) DO NOTHING"));
  assert.ok(exhaustion.sql.includes("'lease_expired'"));
  assert.ok(claim, "dispatcher attempts to claim only eligible work");
  assert.match(claim.sql, /attempt_count < \$3/);
  assert.match(claim.sql, /state = 'queued'/);
  assert.match(claim.sql, /state = 'running' AND lease_expires_at <= clock_timestamp\(\)/);
  assert.match(claim.sql, /uci_cd_installation_repositories/);
  assert.match(claim.sql, /link\.installation_id = \$4/);
  assert.match(claim.sql, /COUNT\(\*\).*uci_cd_installation_repositories/s);
  assert.deepEqual(claim.values, ["worker-1", 120, 4, 11]);
  assert.deepEqual(exhaustion.values, [4, 11]);
  assert.match(exhaustion.sql, /link\.installation_id = \$2/);
  const beginIndex = statements.findIndex(x => x.sql === "BEGIN");
  const exhaustionIndex = statements.findIndex(x => x.sql.includes("SET state = 'failure'"));
  const claimIndex = statements.findIndex(x => x.sql.includes("WITH candidate AS"));
  const commitIndex = statements.findIndex(x => x.sql === "COMMIT");
  assert.ok(beginIndex < exhaustionIndex && exhaustionIndex < claimIndex && claimIndex < commitIndex,
    "terminal state and publication outbox intent commit atomically before claiming more work");
});


test("rolls back a claimed lease when database time leaves less than the minimum grant lifetime", async () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const { PostgresWorkerDispatcher } = await dispatcherPromise;
  const { pool, statements } = fakePool({
    leaseExpiresAt: new Date(now + 20_000).toISOString()
  });
  const dispatcher = new PostgresWorkerDispatcher(pool, config(privateKey));

  await assert.rejects(
    () => dispatcher.dispatchNext(),
    /insufficient remaining time/
  );
  assert.equal(statements.some(x => x.sql.includes("INSERT INTO uci_cd_execution_grants")), false);
  assert.ok(statements.some(x => x.sql === "ROLLBACK"));
  assert.equal(statements.some(x => x.sql === "COMMIT"), false);
});


test("writes the running Check Run outbox event in the same transaction as lease and grant", async () => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const { PostgresWorkerDispatcher } = await dispatcherPromise;
  const { pool, statements } = fakePool();
  await new PostgresWorkerDispatcher(pool, config(privateKey)).dispatchNext();
  const running = statements.find(x => x.sql.includes("'job_running'"));
  const grant = statements.findIndex(x => x.sql.includes("INSERT INTO uci_cd_execution_grants"));
  const runningIndex = statements.findIndex(x => x.sql.includes("'job_running'"));
  const commit = statements.findIndex(x => x.sql === "COMMIT");
  assert.ok(running);
  assert.deepEqual(running.values, [jobRow.id, "worker-1", 3]);
  assert.ok(grant < runningIndex && runningIndex < commit);
  assert.match(running.sql, /ON CONFLICT \(job_id, event_type\) DO UPDATE/);
  assert.match(running.sql, /leaseGeneration/);
});
