const test = require("node:test");
const assert = require("node:assert/strict");
const compositionModule = import("../dist/github-app-worker-composition.js");

function emptyPool() {
  const calls = [];
  return {
    calls,
    async connect() {
      return {
        async query(sql, values) {
          calls.push({ sql, values });
          if (sql.includes("WITH candidate")) return { rows: [], rowCount: 0 };
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
  };
}
const capabilities = {
  isolation: "container", network: "disabled", secrets: "none", workspace: "ephemeral-copy"
};

test("composes PostgreSQL stores, authorizer, publisher factory and worker without starting a loop", async () => {
  const { createGitHubAppWorkerComposition } = await compositionModule;
  const pool = emptyPool();
  let clears = 0;
  const composition = createGitHubAppWorkerComposition({
    pool,
    workerId: "worker-composed",
    tokenProvider: {
      async getToken() { return "token"; },
      invalidate() {},
      clear() { clears += 1; }
    },
    createClient() { throw new Error("client must not be created while no job is queued"); },
    repositoryContextResolver: { async resolve() { throw new Error("resolver must not be called"); } },
    executionProvider: { capabilities, async execute() { throw new Error("executor must not be called"); } }
  });
  assert.deepEqual(await composition.worker.processNext(), { status: "idle" });
  assert.ok(pool.calls.some(call => call.sql === "BEGIN"));
  assert.ok(pool.calls.some(call => call.sql.includes("WITH candidate")));
  assert.equal(clears, 0);
  composition.dispose();
  assert.equal(clears, 1);
});

test("validates composition dependencies and isolated provider before returning worker", async () => {
  const { createGitHubAppWorkerComposition } = await compositionModule;
  assert.throws(() => createGitHubAppWorkerComposition({ pool: {}, workerId: "worker" }), /PostgreSQL pool/);
  assert.throws(() => createGitHubAppWorkerComposition({
    pool: emptyPool(), workerId: "worker",
    tokenProvider: { async getToken() { return "x"; }, invalidate() {}, clear() {} },
    createClient() { return {}; },
    repositoryContextResolver: { async resolve() { return { installationId: 1, repositoryId: 1, currentHeadSha: "a".repeat(40) }; } },
    executionProvider: { capabilities: { ...capabilities, secrets: "available" }, async execute() { return { state: "success" }; } }
  }), /isolated provider/);
});
