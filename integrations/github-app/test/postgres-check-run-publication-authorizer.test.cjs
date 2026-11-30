const test = require("node:test");
const assert = require("node:assert/strict");
const authorizerModule = import("../dist/postgres-check-run-publication-authorizer.js");

const now = "2026-11-29T12:00:00.000Z";
function job(state = "queued", overrides = {}) {
  return {
    id: "owner/repo:17:" + "a".repeat(40),
    repository: "owner/repo",
    pullRequestNumber: 17,
    headSha: "a".repeat(40),
    state,
    installationId: 111,
    repositoryId: 222,
    createdAt: now,
    updatedAt: now,
    ...overrides
  };
}
function row(state = "queued", overrides = {}) {
  return {
    repository: "owner/repo",
    pull_request_number: 17,
    head_sha: "a".repeat(40),
    state,
    installation_id: "111",
    repository_id: "222",
    lease_owner: null,
    lease_generation: "0",
    lease_expires_at: null,
    ...overrides
  };
}
function harness(resultRow, error) {
  const calls = [];
  let released = false;
  return {
    calls,
    get released() { return released; },
    pool: {
      async connect() {
        return {
          async query(sql, values) {
            calls.push({ sql, values });
            if (error) throw error;
            return { rows: resultRow ? [resultRow] : [], rowCount: resultRow ? 1 : 0 };
          },
          release() { released = true; }
        };
      }
    }
  };
}

test("allows queued publication only for the exact persisted queued job", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const h = harness(row());
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  assert.equal(await authorizer.canPublish({ job: job(), intent: "queued", now }), true);
  assert.match(h.calls[0].sql, /FROM uci_cd_jobs/);
  assert.deepEqual(h.calls[0].values, [job().id]);
  assert.equal(h.released, true);
});

test("denies queued publication for mismatched repository, SHA, or installation identity", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const h = harness(row());
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  assert.equal(await authorizer.canPublish({
    job: job("queued", { repositoryId: 999 }), intent: "queued", now
  }), false);
  assert.equal(await authorizer.canPublish({
    job: job("queued", { headSha: "b".repeat(40) }), intent: "queued", now
  }), false);
  assert.equal(h.calls.length, 0);
});

test("running publication requires the current owner, fencing generation and unexpired lease", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const h = harness(row("running", {
    lease_owner: "worker-1",
    lease_generation: "3",
    lease_expires_at: "2026-11-29T12:05:00.000Z"
  }));
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  assert.equal(await authorizer.canPublish({
    job: job("running"), intent: "running", workerId: "worker-1", leaseGeneration: 3, now
  }), true);
  assert.equal(await authorizer.canPublish({
    job: job("running"), intent: "running", workerId: "worker-2", leaseGeneration: 3, now
  }), false);
  assert.equal(await authorizer.canPublish({
    job: job("running"), intent: "running", workerId: "worker-1", leaseGeneration: 2, now
  }), false);
});

test("running publication is denied after lease expiry", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const h = harness(row("running", {
    lease_owner: "worker-1",
    lease_generation: "3",
    lease_expires_at: "2026-11-29T11:59:59.000Z"
  }));
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  assert.equal(await authorizer.canPublish({
    job: job("running"), intent: "running", workerId: "worker-1", leaseGeneration: 3, now
  }), false);
});

test("terminal publication requires persisted terminal state and the same fencing generation", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const h = harness(row("success", { lease_generation: "3" }));
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  assert.equal(await authorizer.canPublish({
    job: job("success"), intent: "terminal", workerId: "worker-1", leaseGeneration: 3, now
  }), true);
  assert.equal(await authorizer.canPublish({
    job: job("failure"), intent: "terminal", workerId: "worker-1", leaseGeneration: 3, now
  }), false);
  assert.equal(await authorizer.canPublish({
    job: job("success"), intent: "terminal", workerId: "worker-1", leaseGeneration: 2, now
  }), false);
});

test("denies missing jobs, missing installation identity and invalid worker claims", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const h = harness(undefined);
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  assert.equal(await authorizer.canPublish({ job: job(), intent: "queued", now }), false);
  assert.equal(await authorizer.canPublish({
    job: job("running", { installationId: undefined }),
    intent: "running", workerId: "worker", leaseGeneration: 1, now
  }), false);
  assert.equal(h.calls.length, 1);
});

test("propagates database failures and always releases the connection", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const failure = new Error("database unavailable");
  const h = harness(undefined, failure);
  const authorizer = new PostgresCheckRunPublicationAuthorizer(h.pool);
  await assert.rejects(() => authorizer.canPublish({ job: job(), intent: "queued", now }), error => error === failure);
  assert.equal(h.released, true);
});
