const test = require("node:test");
const assert = require("node:assert/strict");
const publisherModule = import("../dist/check-run-publisher.js");

const sha = "a".repeat(40);
const job = (state = "queued") => ({
  id: "11:22:owner/repo:7:" + sha,
  installationId: 11,
  repositoryId: 22,
  repository: "owner/repo",
  pullRequestNumber: 7,
  headSha: sha,
  state,
  createdAt: "2026-11-29T10:00:00.000Z",
  updatedAt: "2026-11-29T10:00:00.000Z"
});
const input = (state = "queued") => ({
  job: job(state),
  installationId: 11,
  repositoryId: 22,
  currentHeadSha: sha,
  now: "2026-11-29T10:01:00.000Z"
});

function harness(options = {}) {
  const calls = [];
  const rows = new Map();
  let nextId = 100;
  const transport = {
    async findByExternalId(args) {
      calls.push(["find", args]);
      return options.recovered;
    },
    async create(args) {
      calls.push(["create", args]);
      const row = {
        id: nextId++,
        name: args.payload.name,
        head_sha: args.payload.head_sha,
        external_id: args.payload.external_id,
        status: "queued",
        output: { title: "Queued", summary: "Queued" }
      };
      rows.set(row.id, row);
      return row;
    },
    async getById(args) {
      calls.push(["get", args]);
      return options.current || rows.get(args.checkRunId) || {
        id: args.checkRunId,
        name: "Universal CI/CD",
        head_sha: sha,
        external_id: "universal-cicd:11:22:7:" + sha,
        status: "queued"
      };
    },
    async update(args) {
      calls.push(["update", args]);
      const row = {
        id: args.checkRunId,
        name: "Universal CI/CD",
        head_sha: sha,
        external_id: "universal-cicd:11:22:7:" + sha,
        ...args.payload
      };
      rows.set(row.id, row);
      return row;
    }
  };
  const store = {
    ids: new Map(),
    async withPublicationLock(key, work) {
      calls.push(["lock", key]);
      return work();
    },
    async getCheckRunId(id) {
      return this.ids.get(id);
    },
    async saveCheckRunId(id, checkRunId) {
      calls.push(["save", id, checkRunId]);
      this.ids.set(id, checkRunId);
    }
  };
  const authorizer = {
    async canPublish(args) {
      calls.push(["authorize", args.intent]);
      return options.authorized !== false;
    }
  };
  return { publisher: publisherModule.then(({ CheckRunPublisher }) =>
    new CheckRunPublisher(transport, store, authorizer)), calls, store };
}

test("creates a queued Check Run once and persists its ID before updating", async () => {
  const h = harness();
  const publisher = await h.publisher;
  const result = await publisher.publish(input());
  assert.equal(result.status, "queued");
  const names = h.calls.map((call) => call[0]);
  assert.deepEqual(names, ["lock", "authorize", "find", "create", "save", "get", "update"]);
  assert.equal(h.store.ids.get(job().id), 100);
});

test("recovers a remote Check Run by external_id after a lost local save", async () => {
  const recovered = {
    id: 456,
    name: "Universal CI/CD",
    head_sha: sha,
    external_id: "universal-cicd:11:22:7:" + sha,
    status: "queued"
  };
  const h = harness({ recovered });
  const publisher = await h.publisher;
  await publisher.publish(input());
  assert.equal(h.store.ids.get(job().id), 456);
  assert.equal(h.calls.some((call) => call[0] === "create"), false);
});

test("does not regress an already completed Check Run", async () => {
  const h = harness({
    current: {
      id: 321,
      name: "Universal CI/CD",
      head_sha: sha,
      external_id: "universal-cicd:11:22:7:" + sha,
      status: "completed",
      conclusion: "success"
    }
  });
  const publisher = await h.publisher;
  await assert.rejects(() => publisher.publish(input("running")), /already completed/);
  assert.equal(h.calls.some((call) => call[0] === "update"), false);
});

test("refuses publication when the trusted authorizer denies it", async () => {
  const h = harness({ authorized: false });
  const publisher = await h.publisher;
  await assert.rejects(() => publisher.publish(input()), /not authorized/);
  assert.equal(h.calls.some((call) => call[0] === "create"), false);
});

test("requires the worker authorization path for running updates", async () => {
  const h = harness();
  const publisher = await h.publisher;
  await publisher.publish({
    ...input("running"),
    workerId: "worker-a",
    leaseGeneration: 3
  });
  const authorization = h.calls.find((call) => call[0] === "authorize");
  assert.equal(authorization[1], "running");
});

test("rejects a recovered Check Run whose SHA or correlation ID differs", async () => {
  const h = harness({ recovered: {
    id: 900,
    name: "Universal CI/CD",
    head_sha: "b".repeat(40),
    external_id: "universal-cicd:11:22:7:" + sha,
    status: "queued"
  }});
  const publisher = await h.publisher;
  await assert.rejects(() => publisher.publish(input()), /correlation does not match/);
  assert.equal(h.calls.some((call) => call[0] === "update"), false);
});

test("preserves an immutable completed Check Run when its PR head has advanced", async () => {
  const h = harness({
    current: {
      id: 321,
      name: "Universal CI/CD",
      head_sha: sha,
      external_id: "universal-cicd:11:22:7:" + sha,
      status: "completed",
      conclusion: "success"
    }
  });
  const publisher = await h.publisher;
  const result = await publisher.publish({
    ...input("success"),
    currentHeadSha: "b".repeat(40)
  });
  assert.equal(result.status, "completed");
  assert.equal(result.conclusion, "success");
  assert.equal(h.calls.some(call => call[0] === "update"), false);
});

test("still rejects a mismatched conclusion on the same current head", async () => {
  const h = harness({
    current: {
      id: 322,
      name: "Universal CI/CD",
      head_sha: sha,
      external_id: "universal-cicd:11:22:7:" + sha,
      status: "completed",
      conclusion: "failure"
    }
  });
  const publisher = await h.publisher;
  await assert.rejects(() => publisher.publish(input("success")), /already completed Check Run/);
});

test("rejects Check Run publication when job identity and publisher scope differ", async () => {
  const h = harness();
  const publisher = await h.publisher;
  await assert.rejects(() => publisher.publish({
    ...input("success"),
    installationId: 999
  }), /scope does not match/);
  assert.equal(h.calls.some(call => call[0] === "authorize"), false);
});
