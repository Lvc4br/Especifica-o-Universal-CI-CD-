const test = require("node:test");
const assert = require("node:assert/strict");

const {
  createProbotInstallationTokenMinter,
  createProbotInstallationChecksClientFactory,
  createProbotPostgresInstallationCheckRunOutbox,
  runProbotPostgresInstallationCheckRunOutbox,
  createProbotPostgresQualityGateFinalizer
} = require("../dist/probot-installation-auth.js");

test("Probot token minter requests a scoped installation grant", async () => {
  const calls = [];
  const app = {
    auth: async (...args) => {
      calls.push(args);
      return {
        auth: async (options) => {
          calls.push(options);
          return {
            token: "installation-token",
            expiresAt: "2030-01-01T00:00:00.000Z"
          };
        }
      };
    }
  };

  const mint = createProbotInstallationTokenMinter(app);
  const grant = await mint(42);

  assert.deepEqual(calls, [[], { type: "installation", installationId: 42, refresh: true }]);
  assert.deepEqual(grant, {
    token: "installation-token",
    expiresAt: "2030-01-01T00:00:00.000Z"
  });
});

test("Probot client factory creates a token-authenticated Checks and Pulls client", async () => {
  class FakeOctokit {
    constructor(options) {
      this.authToken = options.auth.token;
      this.log = options.log;
      this.throttle = options.throttle;
      this.request = options.request;
      this.rest = { checks: {}, pulls: {}, repos: {} };
    }
  }

  let appAuthCalls = 0;
  const app = {
    auth: async () => {
      appAuthCalls += 1;
      return {
        constructor: FakeOctokit,
        log: { child: (bindings) => ({ bindings }) }
      };
    }
  };

  const createClient = createProbotInstallationChecksClientFactory(app);
  const [first, second] = await Promise.all([
    createClient("token-one", 42),
    createClient("token-two", 42)
  ]);

  assert.equal(appAuthCalls, 1);
  assert.equal(first.authToken, "token-one");
  assert.equal(second.authToken, "token-two");
  assert.deepEqual(first.throttle, { enabled: false });
  assert.deepEqual(first.request, { timeout: 30_000 });
  assert.deepEqual(first.log, { bindings: { name: "github-installation" } });
  assert.notEqual(first, second);
});

test("Probot client factory rejects malformed credentials before client creation", async () => {
  let appAuthCalls = 0;
  const createClient = createProbotInstallationChecksClientFactory({
    auth: async () => {
      appAuthCalls += 1;
      return { constructor: class {}, log: { child: () => ({}) } };
    }
  });

  await assert.rejects(() => createClient("bad token", 42), /valid installation token/);
  await assert.rejects(() => createClient("token\nwith-newline", 42), /valid installation token/);
  await assert.rejects(() => createClient("valid-token", 0), /positive safe integer/);
  assert.equal(appAuthCalls, 0);
});

test("Probot PostgreSQL outbox composition binds token auth to one installation", () => {
  const {
    createProbotPostgresInstallationCheckRunOutbox
  } = require("../dist/probot-installation-auth.js");
  const processor = createProbotPostgresInstallationCheckRunOutbox({
    app: { auth: async () => ({}) },
    pool: { connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) },
    installationId: 42
  });

  assert.equal(typeof processor.processBatch, "function");
});

test("Probot PostgreSQL outbox composition rejects missing host dependencies", () => {
  const {
    createProbotPostgresInstallationCheckRunOutbox
  } = require("../dist/probot-installation-auth.js");

  assert.throws(() => createProbotPostgresInstallationCheckRunOutbox({
    app: { auth: async () => ({}) },
    pool: {},
    installationId: 42
  }), /Probot app, PostgreSQL pool and positive installationId/);
});

test("Probot Quality Gate finalizer composition validates its hosted dependencies", () => {
  assert.throws(() => createProbotPostgresQualityGateFinalizer({
    app: { auth: async () => ({}) },
    pool: {},
    installationId: 42
  }), /Probot app, PostgreSQL pool and positive installationId/);
});

test("Probot Quality Gate finalizer composition returns a callable terminal publisher", () => {
  const finalize = createProbotPostgresQualityGateFinalizer({
    app: { auth: async () => ({}) },
    pool: { connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) },
    installationId: 42
  });
  assert.equal(typeof finalize, "function");
});

test("Probot client factory rejects a client missing the repository lookup API", async () => {
  class ChecksOnlyOctokit {
    constructor(options) {
      this.rest = { checks: {}, pulls: {} };
    }
  }
  const createClient = createProbotInstallationChecksClientFactory({
    auth: async () => ({
      constructor: ChecksOnlyOctokit,
      log: { child: () => ({}) }
    })
  });
  await assert.rejects(
    () => createClient("valid-token", 42),
    /Checks, Pull Requests and Repositories APIs/
  );
});


test("Probot PostgreSQL outbox runner requires a shutdown signal", async () => {
  await assert.rejects(
    () => runProbotPostgresInstallationCheckRunOutbox({
      app: { auth: async () => ({}) },
      pool: { connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) },
      installationId: 42
    }),
    /AbortSignal is required/
  );
});

test("Probot PostgreSQL outbox runner exits cleanly when shutdown is already requested", async () => {
  const controller = new AbortController();
  controller.abort();
  let authCalls = 0;
  const result = await runProbotPostgresInstallationCheckRunOutbox({
    app: { auth: async () => { authCalls++; return {}; } },
    pool: { connect: async () => ({ query: async () => ({ rows: [] }), release() {} }) },
    installationId: 42,
    signal: controller.signal
  });
  assert.equal(authCalls, 0);
  assert.deepEqual(result, {
    batches: 0, claimed: 0, delivered: 0, retried: 0, stale: 0, errors: 0
  });
});
