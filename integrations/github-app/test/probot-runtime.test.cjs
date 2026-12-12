const test = require("node:test");
const assert = require("node:assert/strict");
const runtimeModule = import("../dist/probot-runtime.js");

function fakeStore() {
  const deliveries = new Map();
  const jobs = new Map();
  return {
    deliveries,
    jobs,
    async enqueueDeliveryAndJob(record, job) {
      if (deliveries.has(record.deliveryId)) return "duplicate-delivery";
      deliveries.set(record.deliveryId, record.payloadDigest);
      if (jobs.has(job.id)) return "duplicate-job";
      jobs.set(job.id, job);
      return "accepted";
    }
  };
}
function fakeApp() {
  const handlers = new Map();
  return {
    handlers,
    on(event, handler) { handlers.set(event, handler); }
  };
}
function context(action = "opened", deliveryId = "delivery-1") {
  return {
    id: deliveryId,
    payload: {
      action,
      repository: { full_name: "owner/repo" },
      pull_request: { number: 4, head: { sha: "a".repeat(40) } }
    },
    log: { info() {} }
  };
}

test("registers Probot handlers and enqueues only after middleware dispatch", async () => {
  const { createGitHubApp } = await runtimeModule;
  const store = fakeStore();
  const app = fakeApp();
  createGitHubApp({
    orchestrationStore: store,
    now: () => new Date("2026-11-29T20:30:00.000Z")
  })(app);
  assert.equal(app.handlers.has("pull_request.opened"), true);
  assert.equal(app.handlers.has("pull_request.synchronize"), true);
  assert.equal(app.handlers.has("installation.created"), true);
  await app.handlers.get("pull_request.opened")(context());
  assert.equal(store.deliveries.size, 1);
  assert.equal(store.jobs.size, 1);
});

test("uses delivery ID for idempotency across Probot retries", async () => {
  const { createGitHubApp } = await runtimeModule;
  const store = fakeStore();
  const app = fakeApp();
  createGitHubApp({ orchestrationStore: store })(app);
  const handler = app.handlers.get("pull_request.opened");
  await handler(context("opened", "same-delivery"));
  await handler(context("opened", "same-delivery"));
  assert.equal(store.deliveries.size, 1);
  assert.equal(store.jobs.size, 1);
});

test("allows storage errors to propagate for webhook retry", async () => {
  const { createGitHubApp } = await runtimeModule;
  const app = fakeApp();
  createGitHubApp({
    orchestrationStore: {
      async enqueueDeliveryAndJob() { throw new Error("database unavailable"); }
    }
  })(app);
  await assert.rejects(
    () => app.handlers.get("pull_request.opened")(context()),
    /database unavailable/
  );
});

test("default passive mode does not enqueue without an injected store", async () => {
  const { registerGitHubAppHandlers } = await runtimeModule;
  const app = fakeApp();
  registerGitHubAppHandlers(app);
  await app.handlers.get("pull_request.opened")(context());
});

test("synchronize events enqueue a distinct head revision", async () => {
  const { createGitHubApp } = await runtimeModule;
  const store = fakeStore();
  const app = fakeApp();
  createGitHubApp({ orchestrationStore: store })(app);
  await app.handlers.get("pull_request.opened")(context());
  const next = context("synchronize", "delivery-2");
  next.payload.pull_request.head.sha = "b".repeat(40);
  await app.handlers.get("pull_request.synchronize")(next);
  assert.equal(store.jobs.size, 2);
});


test("composes Probot PR ingress with the injected PostgreSQL orchestration store", async () => {
  const { createPostgresGitHubApp } = await runtimeModule;
  const statements = [];
  let released = false;
  const pool = {
    async connect() {
      return {
        async query(sql, values = []) {
          statements.push(sql.trim().split(/\\s+/).slice(0, 3).join(" "));
          if (sql.includes("INSERT INTO uci_cd_deliveries")) {
            return { rows: [{ delivery_id: values[0] }], rowCount: 1 };
          }
          if (sql.includes("INSERT INTO uci_cd_jobs")) {
            return { rows: [{ id: values[0] }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release() { released = true; }
      };
    }
  };
  const app = fakeApp();
  createPostgresGitHubApp({
    pool,
    now: () => new Date("2026-12-12T20:00:00.000Z")
  })(app);
  await app.handlers.get("pull_request.opened")(context("opened", "postgres-delivery"));
  assert.deepEqual(statements, [
    "BEGIN",
    "INSERT INTO uci_cd_deliveries",
    "INSERT INTO uci_cd_jobs",
    "COMMIT"
  ]);
  assert.equal(released, true);
});
