const test = require("node:test");
const assert = require("node:assert/strict");
const runtimeModule = import("../dist/runtime.js");

const requiredConstraints = [
  "uci_cd_deliveries_pkey", "uci_cd_jobs_pkey", "uci_cd_jobs_pr_head_unique",
  "uci_cd_jobs_installation_id_positive", "uci_cd_jobs_repository_id_positive"
];

const required = [
  ["uci_cd_deliveries", "delivery_id"],
  ["uci_cd_deliveries", "received_at"],
  ["uci_cd_deliveries", "payload_digest"],
  ["uci_cd_jobs", "id"],
  ["uci_cd_jobs", "repository"],
  ["uci_cd_jobs", "pull_request_number"],
  ["uci_cd_jobs", "head_sha"],
  ["uci_cd_jobs", "state"],
  ["uci_cd_jobs", "created_at"],
  ["uci_cd_jobs", "updated_at"],
  ["uci_cd_jobs", "installation_id"],
  ["uci_cd_jobs", "repository_id"]
];

function schemaPool(rows = required.map(([table_name, column_name]) => ({ table_name, column_name })), constraints = requiredConstraints.map(conname => ({ conname }))) {
  const calls = [];
  let released = false;
  return {
    calls,
    get released() { return released; },
    pool: {
      async connect() {
        return {
          async query(sql) {
            calls.push(sql);
            const resultRows = sql.includes("pg_constraint") ? constraints : rows;
            return { rows: resultRows, rowCount: resultRows.length };
          },
          release() { released = true; }
        };
      }
    }
  };
}

test("schema preflight checks required 001/003 columns and releases its connection", async () => {
  const { assertGitHubAppSchema } = await runtimeModule;
  const h = schemaPool();
  await assertGitHubAppSchema(h.pool);
  assert.match(h.calls[0], /information_schema\.columns/);
  assert.match(h.calls[1], /pg_constraint/);
  assert.equal(h.released, true);
});

test("schema preflight fails closed when a migration column is missing", async () => {
  const { assertGitHubAppSchema } = await runtimeModule;
  const h = schemaPool(required.slice(0, -2).map(([table_name, column_name]) => ({ table_name, column_name })));
  await assert.rejects(() => assertGitHubAppSchema(h.pool), /Apply migrations 001 and 003/);
  assert.equal(h.released, true);
});

test("schema preflight rejects missing idempotency constraints", async () => {
  const { assertGitHubAppSchema } = await runtimeModule;
  const h = schemaPool(undefined, requiredConstraints.slice(0, -1).map(conname => ({ conname })));
  await assert.rejects(() => assertGitHubAppSchema(h.pool), /constraints are incomplete/);
  assert.equal(h.released, true);
});

test("runtime registers only PR metadata ingestion after successful schema preflight", async () => {
  const { registerGitHubAppRuntime } = await runtimeModule;
  const h = schemaPool();
  const handlers = new Map();
  const app = { on(event, handler) { handlers.set(event, handler); } };
  const runtime = await registerGitHubAppRuntime({
    app, pool: h.pool, now: () => "2026-11-29T12:00:00.000Z"
  });
  assert.ok(runtime.store);
  assert.deepEqual([...handlers.keys()], ["pull_request.opened", "pull_request.synchronize"]);
  assert.equal(h.released, true);
});

test("runtime does not register event handlers when schema preflight fails", async () => {
  const { registerGitHubAppRuntime } = await runtimeModule;
  const h = schemaPool([]);
  const handlers = new Map();
  const app = { on(event, handler) { handlers.set(event, handler); } };
  await assert.rejects(() => registerGitHubAppRuntime({ app, pool: h.pool }), /Apply migrations 001 and 003/);
  assert.equal(handlers.size, 0);
  assert.equal(h.released, true);
});
