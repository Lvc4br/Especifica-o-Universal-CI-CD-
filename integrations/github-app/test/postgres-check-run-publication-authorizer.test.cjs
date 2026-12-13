const test = require("node:test");
const assert = require("node:assert/strict");
const authorizerModule = import("../dist/postgres-check-run-publication-authorizer.js");

function harness(rows) {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows, rowCount: rows.length };
    },
    release() { calls.push({ release: true }); }
  };
  return { calls, pool: { async connect() { return client; } } };
}

const job = {
  id: "owner/repo:12:" + "b".repeat(40),
  repository: "owner/repo",
  pullRequestNumber: 12,
  headSha: "b".repeat(40),
  state: "success",
  createdAt: "2026-12-12T20:00:00.000Z",
  updatedAt: "2026-12-12T20:01:00.000Z"
};

test("authorizes queued Check Run only while the exact job remains queued", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const h = harness([{ id: job.id }]);
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  assert.equal(await authorizer.canPublish({
    job: { ...job, state: "queued" },
    intent: "queued",
    now: "2026-12-12T20:00:00.000Z"
  }), true);
  assert.match(h.calls[0].sql, /state = 'queued'/);
});

test("requires the live exact lease for running publication", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const h = harness([]);
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  assert.equal(await authorizer.canPublish({
    job: { ...job, state: "running" },
    intent: "running",
    workerId: "worker-1",
    leaseGeneration: 4,
    now: "2026-12-12T20:00:00.000Z"
  }), false);
  assert.match(h.calls[0].sql, /lease_generation = \$6/);
  assert.match(h.calls[0].sql, /lease_expires_at >/);
});

test("requires the committed artifact and exact fenced identity for terminal publication", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const h = harness([{ id: job.id }]);
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  assert.equal(await authorizer.canPublish({
    job,
    intent: "terminal",
    workerId: "worker-1",
    leaseGeneration: 4,
    now: "2026-12-12T20:02:00.000Z"
  }), true);
  assert.match(h.calls[0].sql, /INNER JOIN uci_cd_quality_gate_artifacts/);
  assert.match(h.calls[0].sql, /artifact\.lease_generation = \$7/);
});

test("rejects terminal publication without worker lease identity", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const h = harness([{ id: job.id }]);
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  assert.equal(await authorizer.canPublish({
    job,
    intent: "terminal",
    now: "2026-12-12T20:02:00.000Z"
  }), false);
  assert.equal(h.calls.filter(call => typeof call.sql === "string").length, 0);
});

test("authorizes lease-expiry operational failure without fabricating a Quality Gate artifact", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const h = harness([{ id: job.id }]);
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  assert.equal(await authorizer.canPublish({
    job: { ...job, state: "failure" },
    intent: "terminal",
    terminalReason: "lease_expired",
    now: "2026-12-12T20:02:00.000Z"
  }), true);
  assert.match(h.calls[0].sql, /last_error_code = 'lease_expired'/);
  assert.match(h.calls[0].sql, /lease_owner IS NULL AND lease_expires_at IS NULL/);
  assert.doesNotMatch(h.calls[0].sql, /uci_cd_quality_gate_artifacts/);
});

test("rejects lease-expiry publication for non-failure jobs", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const h = harness([{ id: job.id }]);
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  assert.equal(await authorizer.canPublish({
    job,
    intent: "terminal",
    terminalReason: "lease_expired",
    now: "2026-12-12T20:02:00.000Z"
  }), false);
  assert.equal(h.calls.filter(call => typeof call.sql === "string").length, 0);
});
