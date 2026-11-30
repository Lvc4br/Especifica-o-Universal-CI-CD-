const test = require("node:test");
const assert = require("node:assert/strict");
const factoryModule = import("../dist/installation-check-run-publisher.js");

function fakeClient() {
  return {
    rest: {
      checks: {
        async listForRef() { return { data: { check_runs: [] } }; },
        async create() { throw new Error("not called by factory construction"); },
        async get() { throw new Error("not called by factory construction"); },
        async update() { throw new Error("not called by factory construction"); }
      }
    }
  };
}

test("factory creates publisher using Probot installation-scoped client", async () => {
  const { createInstallationCheckRunPublisherFactory } = await factoryModule;
  const calls = [];
  const pool = { async connect() { throw new Error("store must be lazy until publish"); } };
  const app = {
    async getInstallationOctokit(installationId) {
      calls.push(installationId);
      return fakeClient();
    }
  };
  const factory = createInstallationCheckRunPublisherFactory({
    app, pool, authorizer: { async canPublish() { return true; } }
  });
  const publisher = await factory.forInstallation(111);
  assert.equal(typeof publisher.publish, "function");
  assert.deepEqual(calls, [111]);
});

test("factory validates installation ID before requesting a client", async () => {
  const { createInstallationCheckRunPublisherFactory } = await factoryModule;
  let calls = 0;
  const factory = createInstallationCheckRunPublisherFactory({
    app: { async getInstallationOctokit() { calls += 1; return fakeClient(); } },
    pool: { async connect() { throw new Error("not used"); } },
    authorizer: { async canPublish() { return true; } }
  });
  await assert.rejects(() => factory.forInstallation(0), /positive safe integer/);
  await assert.rejects(() => factory.forInstallation(Number.MAX_SAFE_INTEGER + 1), /positive safe integer/);
  assert.equal(calls, 0);
});

test("factory asks Probot for the exact installation and does not expose tokens", async () => {
  const { createInstallationCheckRunPublisherFactory } = await factoryModule;
  const ids = [];
  const factory = createInstallationCheckRunPublisherFactory({
    app: { async getInstallationOctokit(id) { ids.push(id); return fakeClient(); } },
    pool: { async connect() { throw new Error("not used"); } },
    authorizer: { async canPublish() { return true; } }
  });
  const publisher = await factory.forInstallation(7);
  assert.deepEqual(ids, [7]);
  assert.equal("token" in publisher, false);
  assert.equal("privateKey" in publisher, false);
});

test("factory supplies the durable PostgreSQL authorizer when none is injected", async () => {
  const { createInstallationCheckRunPublisherFactory } = await factoryModule;
  const pool = { async connect() { throw new Error("authorizer queries only during publish"); } };
  const factory = createInstallationCheckRunPublisherFactory({
    app: { async getInstallationOctokit() { return fakeClient(); } },
    pool
  });
  const publisher = await factory.forInstallation(111);
  assert.equal(typeof publisher.publish, "function");
});
