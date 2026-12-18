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
            id: 9, job_id: "owner/repo:7:" + "a".repeat(40), event_type: "lease_expired", payload: {},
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

test("composes one complete operational delivery through trusted installation APIs and Check Runs", async () => {
  const { createInstallationCheckRunOutbox } = await modulePromise;
  const headSha = "a".repeat(40);
  const jobId = "owner/repo:7:" + headSha;
  const claimRow = {
    id: "9", job_id: jobId, event_type: "lease_expired", payload: {}, attempts: 1,
    claim_token: "11111111-1111-4111-8111-111111111111",
    repository: "owner/repo", pull_request_number: 7, head_sha: headSha,
    state: "failure", created_at: new Date("2026-12-12T12:00:00Z"),
    updated_at: new Date("2026-12-12T12:01:00Z")
  };
  const dbCalls = [];
  const pool = {
    async connect() {
      return {
        async query(sql, values = []) {
          dbCalls.push({ sql, values });
          if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return { rows: [], rowCount: null };
          if (sql.includes("WITH candidates AS")) return { rows: [claimRow], rowCount: 1 };
          if (sql.includes("SELECT id FROM uci_cd_jobs")) return { rows: [{ id: jobId }], rowCount: 1 };
          if (sql.includes("pg_advisory_lock") || sql.includes("pg_advisory_unlock")) return { rows: [], rowCount: 1 };
          if (sql.includes("SELECT check_run_id")) return { rows: [{ check_run_id: null }], rowCount: 1 };
          if (sql.includes("SET check_run_id")) return { rows: [], rowCount: 1 };
          if (sql.includes("SET delivered_at")) return { rows: [], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
  const apiCalls = [];
  let checkRun = {
    id: 444, name: "Universal CI/CD", head_sha: headSha,
    external_id: "universal-cicd:11:22:7:" + headSha,
    status: "queued", output: { title: "Queued", summary: "Waiting" }
  };
  const tokenProvider = {
    async getToken(id) { assert.equal(id, 11); return "installation-token"; },
    invalidate() {}
  };
  const worker = createInstallationCheckRunOutbox({
    pool, installationId: 11, tokenProvider,
    async resolveInstallationId(repository) {
      assert.equal(repository, "owner/repo");
      return 11;
    },
    createClient(token, installationId) {
      assert.equal(token, "installation-token");
      assert.equal(installationId, 11);
      return {
        rest: {
          repos: {
            async get(input) {
              apiCalls.push(["repo", input]);
              return { data: { id: 22, full_name: "owner/repo" } };
            }
          },
          pulls: {
            async get(input) {
              apiCalls.push(["pull", input]);
              return { data: { number: 7, head: { sha: headSha } } };
            }
          },
          checks: {
            async listForRef(input) {
              apiCalls.push(["list", input]);
              return { data: { check_runs: [] } };
            },
            async create(input) {
              apiCalls.push(["create", input]);
              checkRun = { ...checkRun, ...input, status: "queued" };
              return { data: checkRun };
            },
            async get(input) {
              apiCalls.push(["get", input]);
              return { data: checkRun };
            },
            async update(input) {
              apiCalls.push(["update", input]);
              checkRun = { ...checkRun, ...input };
              return { data: checkRun };
            },
            async listAnnotations(input) {
              apiCalls.push(["annotations", input]);
              return { data: [] };
            }
          }
        }
      };
    }
  });
  const result = await worker.processBatch();
  assert.equal(result.claimed, 1);
  assert.equal(result.delivered, 1);
  assert.equal(result.retried, 0);
  assert.equal(checkRun.status, "completed");
  assert.equal(checkRun.conclusion, "failure");
  assert.ok(apiCalls.some(call => call[0] === "repo"));
  assert.ok(apiCalls.some(call => call[0] === "pull"));
  assert.ok(apiCalls.some(call => call[0] === "create"));
  assert.ok(apiCalls.some(call => call[0] === "update"));
  assert.ok(dbCalls.some(call => call.sql.includes("SET delivered_at")));
  assert.ok(dbCalls.some(call => call.sql.includes("pg_advisory_lock")));
});

test("PostgreSQL registry-backed composition fails closed when repository ownership is missing", async () => {
  const { createPostgresInstallationCheckRunOutbox } = await modulePromise;
  const headSha = "b".repeat(40);
  const jobId = "owner/repo:8:" + headSha;
  const statements = [];
  const pool = {
    async connect() {
      return {
        async query(sql) {
          statements.push(sql);
          if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return { rows: [], rowCount: null };
          if (sql.includes("WITH candidates AS")) return { rows: [{
            id: "19", job_id: jobId, event_type: "lease_expired", payload: {}, attempts: 1,
            claim_token: "22222222-2222-4222-8222-222222222222",
            repository: "owner/repo", pull_request_number: 8, head_sha: headSha,
            state: "failure", created_at: new Date("2026-12-12T12:00:00Z"),
            updated_at: new Date("2026-12-12T12:01:00Z")
          }], rowCount: 1 };
          if (sql.includes("SELECT installation_id")) return { rows: [], rowCount: 0 };
          if (sql.includes("SET available_at")) return { rows: [], rowCount: 1 };
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
  const worker = createPostgresInstallationCheckRunOutbox({
    pool,
    installationId: 11,
    tokenProvider: {
      async getToken() { throw new Error("must not mint without trusted repository ownership"); },
      invalidate() {}
    },
    createClient() { throw new Error("must not create an API client without trusted ownership"); },
    baseBackoffSeconds: 2
  });
  const result = await worker.processBatch();
  assert.equal(result.claimed, 1);
  assert.equal(result.retried, 1);
  assert.ok(statements.some(sql => sql.includes("SELECT installation_id")));
  assert.ok(statements.some(sql => sql.includes("SET available_at")));
});

