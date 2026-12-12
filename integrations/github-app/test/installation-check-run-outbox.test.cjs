const test = require("node:test");
const assert = require("node:assert/strict");
const modulePromise = import("../dist/installation-check-run-outbox.js");

test("composes a single-installation outbox worker without performing network calls at construction", async () => {
  const { createInstallationCheckRunOutbox } = await modulePromise;
  const statements = [];
  const pool = {
    async connect() {
      return {
        async query(sql, values) {
          statements.push({ sql, values });
          if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: null };
          if (sql.includes("WITH candidates AS")) return { rows: [], rowCount: 0 };
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
  const tokenCalls = [];
  const tokenProvider = {
    async getToken(id) { tokenCalls.push(["get", id]); return "installation-token"; },
    invalidate(id) { tokenCalls.push(["invalidate", id]); }
  };
  let clientCreations = 0;
  const worker = createInstallationCheckRunOutbox({
    pool,
    installationId: 11,
    tokenProvider,
    async createClient() {
      clientCreations++;
      throw new Error("must not be called for an empty outbox");
    },
    async resolveInstallationId() { return 11; }
  });
  const result = await worker.processBatch();
  assert.deepEqual(result, { claimed: 0, delivered: 0, retried: 0, stale: 0 });
  assert.equal(clientCreations, 0);
  assert.deepEqual(tokenCalls, []);
  assert.ok(statements.some(item => item.sql.includes("FOR UPDATE OF outbox SKIP LOCKED")));
});

test("requires a valid fixed installation scope and a token provider", async () => {
  const { createInstallationCheckRunOutbox } = await modulePromise;
  const base = {
    pool: { connect: async () => ({ query: async () => ({ rows: [], rowCount: 0 }), release() {} }) },
    installationId: 11,
    tokenProvider: { async getToken() { return "token"; }, invalidate() {} },
    createClient() { return { rest: { checks: {}, pulls: {}, repos: {} } }; },
    async resolveInstallationId() { return 11; }
  };
  assert.throws(() => createInstallationCheckRunOutbox({ ...base, installationId: 0 }),
    /positive installationId/);
  assert.throws(() => createInstallationCheckRunOutbox({ ...base, tokenProvider: undefined }),
    /token provider/);
});

test("does not allow an outbox record to switch the worker to another installation", async () => {
  const { createInstallationCheckRunOutbox } = await modulePromise;
  const statements = [];
  const pool = {
    async connect() {
      return {
        async query(sql) {
          statements.push(sql);
          if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: null };
          if (sql.includes("WITH candidates AS")) return { rows: [{
            id: 9, job_id: "owner/repo:7:" + "a".repeat(40), event_type: "lease_expired",
            attempts: 1, claim_token: "claim", repository: "owner/repo", pull_request_number: 7,
            head_sha: "a".repeat(40), state: "failure",
            created_at: new Date("2026-12-12T12:00:00Z"), updated_at: new Date("2026-12-12T12:01:00Z")
          }], rowCount: 1 };
          if (sql.includes("SET available_at")) return { rows: [], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
  const tokenProvider = { async getToken() { throw new Error("must not mint token"); }, invalidate() {} };
  const worker = createInstallationCheckRunOutbox({
    pool, installationId: 11, tokenProvider,
    createClient() { throw new Error("must not create client"); },
    async resolveInstallationId() { return 99; },
    baseBackoffSeconds: 3
  });
  const result = await worker.processBatch();
  assert.equal(result.retried, 1);
  assert.ok(statements.some(sql => sql.includes("SET available_at")));
});

test("runs the installation-scoped worker until host shutdown", async () => {
  const { runInstallationCheckRunOutboxWorker } = await modulePromise;
  const controller = new AbortController();
  const statements = [];
  const pool = {
    async connect() {
      return {
        async query(sql) {
          statements.push(sql);
          if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") return { rows: [], rowCount: null };
          if (sql.includes("WITH candidates AS")) return { rows: [], rowCount: 0 };
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
  const result = await runInstallationCheckRunOutboxWorker({
    pool, installationId: 11,
    tokenProvider: { async getToken() { throw new Error("empty queue must not request token"); }, invalidate() {} },
    createClient() { throw new Error("empty queue must not create client"); },
    async resolveInstallationId() { return 11; },
    signal: controller.signal,
    onBatch(batch) {
      assert.equal(batch.claimed, 0);
      controller.abort();
    }
  });
  assert.equal(result.batches, 1);
  assert.equal(result.errors, 0);
  assert.ok(statements.some(sql => sql.includes("FOR UPDATE OF outbox SKIP LOCKED")));
});
