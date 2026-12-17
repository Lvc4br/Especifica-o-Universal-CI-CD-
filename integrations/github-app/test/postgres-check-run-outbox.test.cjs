const test = require("node:test");
const assert = require("node:assert/strict");
const modulePromise = import("../dist/postgres-check-run-outbox.js");

const job = {
  id: "owner/repo:7:" + "a".repeat(40),
  repository: "owner/repo",
  pullRequestNumber: 7,
  headSha: "a".repeat(40),
  state: "failure",
  createdAt: "2026-12-12T12:00:00.000Z",
  updatedAt: "2026-12-12T12:01:00.000Z"
};
const row = {
  id: "9",
  job_id: job.id,
  event_type: "lease_expired",
  attempts: 1,
  claim_token: "11111111-1111-4111-8111-111111111111",
  payload: {},
  repository: job.repository,
  pull_request_number: 7,
  head_sha: job.headSha,
  state: "failure",
  created_at: new Date(job.createdAt),
  updated_at: new Date(job.updatedAt)
};

function harness(options = {}) {
  const statements = [];
  const pool = {
    async connect() {
      return {
        async query(sql, values = []) {
          statements.push({ sql, values });
          if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
            return { rows: [], rowCount: null };
          }
          if (sql.includes("WITH candidates AS")) {
            return { rows: options.rows ?? [row], rowCount: (options.rows ?? [row]).length };
          }
          if (sql.includes("SET delivered_at")) {
            return { rows: [], rowCount: options.ackRowCount ?? 1 };
          }
          if (sql.includes("SET available_at")) {
            return { rows: [], rowCount: options.retryRowCount ?? 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() { statements.push({ sql: "RELEASE", values: [] }); }
      };
    }
  };
  const published = [];
  const publisher = {
    async publish(input) {
      published.push(input);
      if (options.publishError) throw new Error("transport failure with secret-like detail");
      return {};
    }
  };
  const contextResolver = {
    async resolve(record) {
      assert.equal(record.job.id, job.id);
      return options.noContext ? undefined : {
        installationId: 11,
        repositoryId: 22,
        currentHeadSha: options.currentHeadSha ?? job.headSha,
        now: "2026-12-12T12:02:00.000Z"
      };
    }
  };
  return { pool, statements, published, publisher, contextResolver };
}

test("claims with SKIP LOCKED, recovers expired locks and acknowledges only its claim token", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const h = harness();
  const consumer = new PostgresCheckRunOutbox({
    ...h, batchSize: 4, now: () => new Date("2026-12-12T12:02:00Z")
  });
  const result = await consumer.processBatch();
  const claim = h.statements.find(s => s.sql.includes("WITH candidates AS"));
  assert.match(claim.sql, /FOR UPDATE OF outbox SKIP LOCKED/);
  assert.match(claim.sql, /locked_until IS NULL OR outbox.locked_until <= clock_timestamp()/);
  assert.match(claim.sql, /claim_token = gen_random_uuid()/);
  assert.match(claim.sql, /attempts = outbox\.attempts \+ 1/);
  assert.deepEqual(claim.values, [4, 120]);
  assert.equal(result.delivered, 1);
  assert.equal(h.published[0].terminalReason, "lease_expired");
  const ack = h.statements.find(s => s.sql.includes("SET delivered_at"));
  assert.match(ack.sql, /claim_token = \$2/);
  assert.deepEqual(ack.values, [9, row.claim_token]);
});

test("rolls back a malformed claimed row before committing its claim", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const malformed = { ...row, head_sha: "not-a-commit-sha" };
  const h = harness({ rows: [malformed] });
  const consumer = new PostgresCheckRunOutbox(h);

  await assert.rejects(() => consumer.processBatch(), /Claimed Check Run outbox row is malformed/);
  assert.ok(h.statements.some(statement => statement.sql === "ROLLBACK"));
  assert.equal(h.statements.some(statement => statement.sql === "COMMIT"), false);
  assert.equal(h.published.length, 0);
});

test("uses bounded exponential retry and never stores transport error text", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const h = harness({ publishError: true });
  const consumer = new PostgresCheckRunOutbox({
    ...h, baseBackoffSeconds: 5, maxBackoffSeconds: 20
  });
  const result = await consumer.processBatch();
  const retry = h.statements.find(s => s.sql.includes("SET available_at"));
  assert.deepEqual(retry.values, [9, row.claim_token, 5, "check_run_publication_failed"]);
  assert.equal(result.retried, 1);
  assert.equal(JSON.stringify(retry.values).includes("secret-like"), false);
  assert.match(retry.sql, /claim_token = \$2/);
});

test("caps exponential backoff and retries when trusted PR context is unavailable", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const h = harness({ noContext: true, rows: [{ ...row, attempts: 8 }] });
  const consumer = new PostgresCheckRunOutbox({
    ...h, baseBackoffSeconds: 5, maxBackoffSeconds: 20
  });
  const result = await consumer.processBatch();
  const retry = h.statements.find(s => s.sql.includes("SET available_at"));
  assert.equal(retry.values[2], 20);
  assert.equal(retry.values[3], "publication_context_unavailable");
  assert.equal(result.retried, 1);
  assert.equal(h.published.length, 0);
});

test("stale claim cannot acknowledge or reschedule a row owned by a newer claim", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const h = harness({ ackRowCount: 0, retryRowCount: 0 });
  const consumer = new PostgresCheckRunOutbox(h);
  const result = await consumer.processBatch();
  assert.equal(result.retried, 1);
  const ack = h.statements.find(s => s.sql.includes("SET delivered_at"));
  assert.match(ack.sql, /claim_token = \$2/);
  const retry = h.statements.find(s => s.sql.includes("SET available_at"));
  assert.match(retry.sql, /claim_token = \$2/);
});

test("rejects unsafe consumer configuration", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const h = harness();
  assert.throws(() => new PostgresCheckRunOutbox({ ...h, batchSize: 0 }), /outside its allowed bounds/);
  assert.throws(() => new PostgresCheckRunOutbox({ ...h, maxBackoffSeconds: 2, baseBackoffSeconds: 5 }),
    /outside its allowed bounds/);
});

test("publishes the old SHA as superseded and records a stale delivery", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const h = harness({ currentHeadSha: "b".repeat(40) });
  const result = await new PostgresCheckRunOutbox(h).processBatch();
  assert.equal(h.published.length, 1);
  assert.equal(h.published[0].currentHeadSha, "b".repeat(40));
  assert.equal(h.published[0].job.headSha, "a".repeat(40));
  assert.equal(h.published[0].terminalReason, "lease_expired");
  assert.equal(result.delivered, 1);
  assert.equal(result.stale, 1);
});

test("terminal Quality Gate outbox invokes the fenced finalizer and acknowledges only after publication", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const terminalRow = {
    ...row,
    event_type: "quality_gate_terminal",
    state: "success",
    payload: { workerId: "worker-42", leaseGeneration: 7 }
  };
  const h = harness({ rows: [terminalRow] });
  const finalized = [];
  const consumer = new PostgresCheckRunOutbox({
    ...h,
    finalizeQualityGate: async input => {
      finalized.push(input);
      return { status: "published" };
    }
  });
  const result = await consumer.processBatch();

  assert.deepEqual(finalized, [{
    jobId: job.id,
    workerId: "worker-42",
    leaseGeneration: 7
  }]);
  assert.equal(h.published.length, 0, "terminal Quality Gate uses its artifact finalizer, not the lease-expired publisher");
  assert.equal(result.delivered, 1);
  assert.equal(result.retried, 0);
  assert.ok(h.statements.some(statement => statement.sql.includes("SET delivered_at")));
});

test("terminal Quality Gate outbox retries when its finalizer reports that the committed result is not ready", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const terminalRow = {
    ...row,
    event_type: "quality_gate_terminal",
    state: "failure",
    payload: { workerId: "worker-42", leaseGeneration: 7 }
  };
  const h = harness({ rows: [terminalRow] });
  const consumer = new PostgresCheckRunOutbox({
    ...h,
    finalizeQualityGate: async () => ({ status: "not-ready" })
  });
  const result = await consumer.processBatch();
  const retry = h.statements.find(statement => statement.sql.includes("SET available_at"));
  assert.equal(result.retried, 1);
  assert.equal(retry.values[3], "quality_gate_result_not_ready");
  assert.equal(h.published.length, 0);
});

test("terminal Quality Gate outbox fails closed when no finalizer is configured", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const terminalRow = {
    ...row,
    event_type: "quality_gate_terminal",
    state: "success",
    payload: { workerId: "worker-42", leaseGeneration: 7 }
  };
  const h = harness({ rows: [terminalRow] });
  const result = await new PostgresCheckRunOutbox(h).processBatch();
  assert.equal(result.retried, 1);
  const retry = h.statements.find(statement => statement.sql.includes("SET available_at"));
  assert.equal(retry.values[3], "check_run_publication_failed");
});

test("malformed terminal Quality Gate payload is retried instead of poisoning the claimed batch", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const terminalRow = {
    ...row,
    event_type: "quality_gate_terminal",
    state: "success",
    payload: { workerId: "worker-42", leaseGeneration: 0 }
  };
  const h = harness({ rows: [terminalRow] });
  const consumer = new PostgresCheckRunOutbox({
    ...h,
    finalizeQualityGate: async () => ({ status: "published" })
  });
  const result = await consumer.processBatch();
  assert.equal(result.retried, 1);
  assert.equal(result.delivered, 0);
  const retry = h.statements.find(statement => statement.sql.includes("SET available_at"));
  assert.equal(retry.values[3], "check_run_publication_failed");
});


test("publishes a queued Check Run only while the durable job remains queued", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const queuedRow = {
    ...row,
    event_type: "job_queued",
    state: "queued",
    payload: {}
  };
  const h = harness({ rows: [queuedRow] });
  const result = await new PostgresCheckRunOutbox(h).processBatch();
  assert.equal(result.delivered, 1);
  assert.equal(result.retried, 0);
  assert.equal(h.published.length, 1);
  assert.equal(h.published[0].job.state, "queued");
  assert.equal("terminalReason" in h.published[0], false);
  assert.ok(h.statements.some(statement => statement.sql.includes("SET delivered_at")));
});

test("acknowledges a delayed queued event without regressing a running job", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const runningRow = {
    ...row,
    event_type: "job_queued",
    state: "running",
    payload: {}
  };
  const h = harness({ rows: [runningRow] });
  const result = await new PostgresCheckRunOutbox(h).processBatch();
  assert.equal(result.delivered, 1);
  assert.equal(result.stale, 1);
  assert.equal(h.published.length, 0);
});


test("publishes in-progress only for the current fenced lease", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const runningRow = {
    ...row,
    event_type: "job_running",
    state: "running",
    lease_owner: "worker-42",
    lease_generation: 7,
    payload: { workerId: "worker-42", leaseGeneration: 7 }
  };
  const h = harness({ rows: [runningRow] });
  const result = await new PostgresCheckRunOutbox(h).processBatch();
  assert.equal(result.delivered, 1);
  assert.equal(result.retried, 0);
  assert.equal(h.published.length, 1);
  assert.equal(h.published[0].job.state, "running");
  assert.equal(h.published[0].workerId, "worker-42");
  assert.equal(h.published[0].leaseGeneration, 7);
  assert.equal("terminalReason" in h.published[0], false);
});

test("does not publish in-progress for a superseded lease generation", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const staleRow = {
    ...row,
    event_type: "job_running",
    state: "running",
    lease_owner: "worker-new",
    lease_generation: 8,
    payload: { workerId: "worker-old", leaseGeneration: 7 }
  };
  const h = harness({ rows: [staleRow] });
  const result = await new PostgresCheckRunOutbox(h).processBatch();
  assert.equal(result.delivered, 1);
  assert.equal(result.stale, 1);
  assert.equal(h.published.length, 0);
});

test("publishes a cancelled terminal Check Run from the durable cancellation event", async () => {
  const { PostgresCheckRunOutbox } = await modulePromise;
  const cancelledRow = { ...row, event_type: "job_cancelled", state: "cancelled",
    payload: {} };
  const h = harness({ rows: [cancelledRow] });
  const result = await new PostgresCheckRunOutbox(h).processBatch();
  assert.equal(result.delivered, 1);
  assert.equal(result.retried, 0);
  assert.equal(h.published.length, 1);
  assert.equal(h.published[0].job.state, "cancelled");
  assert.equal(h.published[0].terminalReason, "job_cancelled");
});
