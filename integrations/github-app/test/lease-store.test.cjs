const test = require("node:test");
const assert = require("node:assert/strict");
const { PostgresJobLeaseStore } = require("../dist/lease-store.js");

test("leased job retains installation and repository identity for downstream GitHub clients", async () => {
  const calls = [];
  let released = false;
  const row = {
    id: "owner/repo:17:" + "a".repeat(40),
    repository: "owner/repo",
    pull_request_number: 17,
    head_sha: "a".repeat(40),
    check_run_id: "91",
    installation_id: "111",
    repository_id: "222",
    created_at: "2026-11-29T12:00:00.000Z",
    updated_at: "2026-11-29T12:00:00.000Z",
    lease_owner: "worker-1",
    lease_expires_at: "2026-11-29T12:05:00.000Z",
    lease_generation: "3",
    attempt_count: "2"
  };
  const pool = {
    async connect() {
      return {
        async query(sql) {
          calls.push(sql.trim());
          if (sql.trim() === "BEGIN" || sql.trim() === "COMMIT") return { rows: [], rowCount: null };
          if (sql.includes("WITH candidate")) return { rows: [row], rowCount: 1 };
          if (sql.includes("UPDATE uci_cd_jobs")) return { rows: [], rowCount: 0 };
          throw new Error("Unexpected SQL: " + sql);
        },
        release() { released = true; }
      };
    }
  };
  const store = new PostgresJobLeaseStore(pool);
  const job = await store.claimNextQueuedJob({
    workerId: "worker-1",
    now: "2026-11-29T12:00:00.000Z",
    leaseDurationSeconds: 300,
    maxAttempts: 5
  });
  assert.equal(job.installationId, 111);
  assert.equal(job.repositoryId, 222);
  assert.equal(job.checkRunId, 91);
  assert.equal(job.leaseGeneration, 3);
  assert.equal(released, true);
});
