const test = require("node:test");
const assert = require("node:assert/strict");
const modulePromise = import("../dist/installation-checks-api.js");

function fakeClient(calls) {
  const response = name => async input => {
    calls.push({ name, input });
    return { data: { ok: true } };
  };
  return {
    rest: {
      checks: {
        listForRef: response("listForRef"),
        create: response("create"),
        get: response("get"),
        listAnnotations: response("listAnnotations"),
        update: response("update")
      }
    }
  };
}
function providerStub() {
  const tokens = [];
  const invalidated = [];
  return {
    tokens, invalidated,
    async getToken(id) { tokens.push(id); return `installation-token-${tokens.length}`; },
    invalidate(id) { invalidated.push(id); }
  };
}

test("binds every Checks API method to the configured installation token", async () => {
  const { createInstallationChecksApi } = await modulePromise;
  const provider = providerStub();
  const calls = [];
  const factoryCalls = [];
  const api = createInstallationChecksApi({
    installationId: 123,
    tokenProvider: provider,
    createClient(token, installationId) {
      factoryCalls.push({ token, installationId });
      return fakeClient(calls);
    }
  });
  await api.rest.checks.listForRef({ owner: "owner", repo: "repo", ref: "a".repeat(40), per_page: 100, page: 1 });
  await api.rest.checks.create({ owner: "owner", repo: "repo", name: "Universal CI/CD", head_sha: "a".repeat(40), status: "queued", external_id: "external" });
  await api.rest.checks.get({ owner: "owner", repo: "repo", check_run_id: 7 });
  await api.rest.checks.listAnnotations({ owner: "owner", repo: "repo", check_run_id: 7, per_page: 100, page: 1 });
  await api.rest.checks.update({ owner: "owner", repo: "repo", check_run_id: 7, status: "in_progress", output: { title: "Running", summary: "Test" } });

  assert.deepEqual(calls.map(call => call.name), ["listForRef", "create", "get", "listAnnotations", "update"]);
  assert.equal(factoryCalls.length, 5);
  assert.ok(factoryCalls.every(call => call.installationId === 123));
  assert.deepEqual(provider.tokens, [123, 123, 123, 123, 123]);
  assert.ok(factoryCalls.every(call => call.token.startsWith("installation-token-")));
});

test("invalidates the installation token on 401 without replaying the operation", async () => {
  const { createInstallationChecksApi } = await modulePromise;
  const provider = providerStub();
  let attempts = 0;
  const api = createInstallationChecksApi({
    installationId: 55,
    tokenProvider: provider,
    createClient() {
      return {
        rest: { checks: {
          listForRef: async () => {
            attempts += 1;
            const error = new Error("bad credentials");
            error.status = 401;
            throw error;
          },
          create: async () => ({ data: {} }),
          get: async () => ({ data: {} }),
          listAnnotations: async () => ({ data: [] }),
          update: async () => ({ data: {} })
        } }
      };
    }
  });
  await assert.rejects(() => api.rest.checks.listForRef({
    owner: "owner", repo: "repo", ref: "a".repeat(40), per_page: 100, page: 1
  }), /bad credentials/);
  assert.equal(attempts, 1);
  assert.deepEqual(provider.invalidated, [55]);
});

test("does not invalidate on non-authentication errors", async () => {
  const { createInstallationChecksApi } = await modulePromise;
  const provider = providerStub();
  const api = createInstallationChecksApi({
    installationId: 55,
    tokenProvider: provider,
    createClient() {
      return {
        rest: { checks: {
          listForRef: async () => { throw Object.assign(new Error("forbidden"), { status: 403 }); },
          create: async () => ({ data: {} }),
          get: async () => ({ data: {} }),
          update: async () => ({ data: {} })
        } }
      };
    }
  });
  await assert.rejects(() => api.rest.checks.listForRef({
    owner: "owner", repo: "repo", ref: "a".repeat(40), per_page: 100, page: 1
  }), /forbidden/);
  assert.deepEqual(provider.invalidated, []);
});

test("rejects invalid installation IDs and malformed client factories", async () => {
  const { createInstallationChecksApi } = await modulePromise;
  const provider = providerStub();
  assert.throws(() => createInstallationChecksApi({
    installationId: 0, tokenProvider: provider, createClient: () => fakeClient([])
  }), /positive safe integer/);
  const api = createInstallationChecksApi({
    installationId: 1, tokenProvider: provider, createClient: () => ({})
  });
  await assert.rejects(() => api.rest.checks.get({
    owner: "owner", repo: "repo", check_run_id: 1
  }), /invalid Checks API client/);
});
