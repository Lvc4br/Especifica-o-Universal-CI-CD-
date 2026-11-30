const test = require("node:test");
const assert = require("node:assert/strict");
const authorizerModule = import("../dist/postgres-check-run-publication-authorizer.js");

const job = {
  id: "owner/repo:7:" + "f".repeat(40),
  repository: "owner/repo",
  pullRequestNumber: 7,
  headSha: "f".repeat(40),
  state: "running",
  createdAt: "2026-11-29T20:00:00.000Z",
  updatedAt: "2026-11-29T20:01:00.000Z"
};
const baseInput = {
  job, intent: "running", workerId: "worker-a", leaseGeneration: 9,
  now: "2026-11-29T20:01:30.000Z"
};
function poolWith(row) {
  const calls = [];
  return {
    calls,
    async connect() {
      return {
        async query(sql, values) {
          calls.push({ sql, values });
          return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
        },
        release() {}
      };
    }
  };
}
const runningRow = {
  state: "running", lease_owner: "worker-a", lease_generation: 9,
  lease_expires_at: "2026-11-29T20:02:00.000Z"
};

test("authorizes a running publication only for the current unexpired lease generation", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const pool = poolWith(runningRow);
  const authorizer = new PostgresCheckRunPublicationAuthorizer(pool);
  assert.equal(await authorizer.canPublish(baseInput), true);
  assert.match(pool.calls[0].sql, /SELECT state/);
  assert.deepEqual(pool.calls[0].values, [job.id, job.repository, job.pullRequestNumber, job.headSha]);
});

test("rejects wrong worker, stale generation, expired lease and missing row", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const authorizer = new PostgresCheckRunPublicationAuthorizer(poolWith(runningRow));
  assert.equal(await authorizer.canPublish({ ...baseInput, job: { ...job, state: "queued" } }), false);
  assert.equal(await authorizer.canPublish({ ...baseInput, workerId: "worker-b" }), false);
  assert.equal(await authorizer.canPublish({ ...baseInput, leaseGeneration: 8 }), false);
  assert.equal(await authorizer.canPublish({ ...baseInput, now: "2026-11-29T20:02:01.000Z" }), false);
  assert.equal(await new PostgresCheckRunPublicationAuthorizer(poolWith(undefined)).canPublish(baseInput), false);
});

test("queued publication requires an unleased queued job and no worker credentials", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const queued = new PostgresCheckRunPublicationAuthorizer(poolWith({
    state: "queued", lease_owner: null, lease_generation: 0, lease_expires_at: null
  }));
  assert.equal(await queued.canPublish({ job: { ...job, state: "queued" }, intent: "queued", now: baseInput.now }), true);
  assert.equal(await queued.canPublish({
    job: { ...job, state: "queued" }, intent: "queued", workerId: "worker-a", now: baseInput.now
  }), false);
  assert.equal(await new PostgresCheckRunPublicationAuthorizer(poolWith({
    state: "queued", lease_owner: null, lease_generation: 0, lease_expires_at: "2026-11-29T20:02:00.000Z"
  })).canPublish({ job: { ...job, state: "queued" }, intent: "queued", now: baseInput.now }), false);
  assert.equal(await new PostgresCheckRunPublicationAuthorizer(poolWith({
    state: "running", lease_owner: "worker-a", lease_generation: 9,
    lease_expires_at: runningRow.lease_expires_at
  })).canPublish({ job: { ...job, state: "queued" }, intent: "queued", now: baseInput.now }), false);
});

test("terminal publication requires the matching terminal state and fencing generation", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  const authorizer = new PostgresCheckRunPublicationAuthorizer(poolWith({
    state: "success", lease_owner: null, lease_generation: 9, lease_expires_at: null
  }));
  assert.equal(await authorizer.canPublish({
    ...baseInput, intent: "terminal", job: { ...job, state: "success" }
  }), true);
  assert.equal(await authorizer.canPublish({
    ...baseInput, intent: "terminal", job: { ...job, state: "failure" }
  }), false);
  assert.equal(await authorizer.canPublish({
    ...baseInput, intent: "terminal", job: { ...job, state: "success" }, leaseGeneration: 8
  }), false);
});

test("rejects malformed publication context and releases database connections", async () => {
  const { PostgresCheckRunPublicationAuthorizer } = await authorizerModule;
  let releases = 0;
  const pool = {
    async connect() {
      return {
        async query() { return { rows: [runningRow], rowCount: 1 }; },
        release() { releases += 1; }
      };
    }
  };
  const authorizer = new PostgresCheckRunPublicationAuthorizer(pool);
  assert.equal(await authorizer.canPublish({ ...baseInput, job: { ...job, headSha: "bad" } }), false);
  assert.equal(releases, 0);
  assert.equal(await authorizer.canPublish(baseInput), true);
  assert.equal(releases, 1);
  assert.throws(() => new PostgresCheckRunPublicationAuthorizer({}), /PostgreSQL pool/);
});
