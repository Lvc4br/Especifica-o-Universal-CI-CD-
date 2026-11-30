const test = require("node:test");
const assert = require("node:assert/strict");
const publisherModule = import("../dist/installation-scoped-check-run-publisher.js");

const sha = "e".repeat(40);
const installationId = 123;
const repositoryId = 456;
const externalId = `universal-cicd:${installationId}:${repositoryId}:7:${sha}`;
const job = {
  id: "123:456:owner/repo:7:" + sha,
  installationId,
  repositoryId,
  repository: "owner/repo",
  pullRequestNumber: 7,
  headSha: sha,
  state: "running",
  createdAt: "2026-11-29T20:00:00.000Z",
  updatedAt: "2026-11-29T20:00:00.000Z"
};
const input = {
  job, installationId, repositoryId, currentHeadSha: sha,
  now: "2026-11-29T20:01:00.000Z", workerId: "worker-1", leaseGeneration: 4
};

function dependencies(createClient, providerOverrides = {}) {
  const tokens = [];
  const invalidations = [];
  const provider = {
    async getToken(id) {
      tokens.push(id);
      return providerOverrides.tokens?.shift() ?? "installation-token";
    },
    invalidate(id) { invalidations.push(id); }
  };
  const store = {
    async withPublicationLock(_key, work) { return work(); },
    async getCheckRunId() { return 77; },
    async saveCheckRunId() {}
  };
  const authorizer = { async canPublish() { return true; } };
  return {
    options: { installationId, tokenProvider: provider, createClient, store, authorizer, retryOptions: { maxAttempts: 1 } },
    tokens, invalidations
  };
}
function checkRun(status = "queued") {
  return {
    id: 77, name: "Universal CI/CD", head_sha: sha, external_id: externalId,
    status, output: { title: "Universal CI/CD", summary: "" }
  };
}
function client({ unauthorized = false } = {}) {
  return {
    rest: { checks: {
      async listForRef() { return { data: { check_runs: [] } }; },
      async create() { return { data: checkRun("queued") }; },
      async get() {
        if (unauthorized) throw Object.assign(new Error("unauthorized"), { status: 401 });
        return { data: checkRun("queued") };
      },
      async update() { return { data: checkRun("in_progress") }; }
    } }
  };
}

test("publishes using a token scoped to the configured installation", async () => {
  const { createInstallationScopedCheckRunPublisher } = await publisherModule;
  const seenTokens = [];
  const deps = dependencies(token => { seenTokens.push(token); return client(); });
  const scoped = createInstallationScopedCheckRunPublisher(deps.options);
  const result = await scoped.publish(input);
  assert.equal(result.status, "in_progress");
  assert.deepEqual(seenTokens, ["installation-token"]);
  assert.deepEqual(deps.tokens, [installationId]);
  assert.deepEqual(deps.invalidations, []);
});

test("refreshes the installation token once after explicit HTTP 401", async () => {
  const { createInstallationScopedCheckRunPublisher } = await publisherModule;
  const seenTokens = [];
  let clients = 0;
  const deps = dependencies(token => {
    seenTokens.push(token);
    clients += 1;
    return client({ unauthorized: clients === 1 });
  }, { tokens: ["expired-token", "fresh-token"] });
  const scoped = createInstallationScopedCheckRunPublisher(deps.options);
  const result = await scoped.publish(input);
  assert.equal(result.status, "in_progress");
  assert.deepEqual(seenTokens, ["expired-token", "fresh-token"]);
  assert.deepEqual(deps.invalidations, [installationId]);
});

test("does not refresh credentials for permission denial or network failure", async () => {
  const { createInstallationScopedCheckRunPublisher } = await publisherModule;
  for (const failure of [
    Object.assign(new Error("forbidden"), { status: 403 }),
    Object.assign(new Error("network reset"), { code: "ECONNRESET" })
  ]) {
    const deps = dependencies(() => ({
      rest: { checks: {
        async listForRef() { return { data: { check_runs: [] } }; },
        async create() { throw failure; },
        async get() { throw failure; },
        async update() { throw failure; }
      } }
    }));
    const scoped = createInstallationScopedCheckRunPublisher(deps.options);
    await assert.rejects(scoped.publish(input));
    assert.deepEqual(deps.invalidations, []);
    assert.equal(deps.tokens.length, 1);
  }
});

test("rejects a publish request for a different installation before obtaining a token", async () => {
  const { createInstallationScopedCheckRunPublisher } = await publisherModule;
  const deps = dependencies(() => client());
  const scoped = createInstallationScopedCheckRunPublisher(deps.options);
  await assert.rejects(scoped.publish({ ...input, installationId: 999 }), /different GitHub App installation/);
  assert.deepEqual(deps.tokens, []);
});
