const test = require("node:test");
const assert = require("node:assert/strict");
const publisherModule = import("../dist/check-run-publisher.js");

const sha = "a".repeat(40);
const job = (state = "queued") => ({
  id: "owner/repo:7:" + sha,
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
      calls.push(["authorize", args.intent, args]);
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

test("accepts an already completed Check Run only when its visible output matches the retry", async () => {
  const h = harness({
    current: {
      id: 322,
      name: "Universal CI/CD",
      head_sha: sha,
      external_id: "universal-cicd:11:22:7:" + sha,
      status: "completed",
      conclusion: "success",
      output: {
        title: "Completed successfully",
        summary: "The orchestration job completed successfully."
      }
    }
  });
  const publisher = await h.publisher;
  const result = await publisher.publish(input("success"));
  assert.equal(result.status, "completed");
  assert.equal(h.calls.some(call => call[0] === "update"), false);
});

test("rejects an already completed Check Run with the same conclusion but stale output", async () => {
  const h = harness({
    current: {
      id: 323,
      name: "Universal CI/CD",
      head_sha: sha,
      external_id: "universal-cicd:11:22:7:" + sha,
      status: "completed",
      conclusion: "success",
      output: {
        title: "Old Quality Gate result",
        summary: "This is a different terminal result."
      }
    }
  });
  const publisher = await h.publisher;
  await assert.rejects(
    () => publisher.publish(input("success")),
    /output does not match the requested publication/
  );
  assert.equal(h.calls.some(call => call[0] === "update"), false);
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

test("publishes trusted Quality Gate summary and annotations on a matching terminal result", async () => {
  const h = harness();
  const publisher = await h.publisher;
  const qualityOutput = {
    title: "Quality Gate aprovado",
    summary: "No blocking findings.",
    annotations: [{
      path: "src/app.py",
      start_line: 8,
      end_line: 8,
      annotation_level: "notice",
      title: "STYLE001",
      message: "Consider simplifying this expression."
    }]
  };
  await publisher.publish({
    ...input("success"),
    qualityGate: { passed: true, output: qualityOutput }
  });
  const update = h.calls.find((call) => call[0] === "update");
  assert.deepEqual(update[1].payload.output, qualityOutput);
});

test("rejects Quality Gate output that contradicts the terminal job result", async () => {
  const h = harness();
  const publisher = await h.publisher;
  await assert.rejects(() => publisher.publish({
    ...input("success"),
    qualityGate: {
      passed: false,
      output: { title: "Quality Gate bloqueado", summary: "Blocking finding." }
    }
  }), /must match the current terminal job result/);
  assert.equal(h.calls.some((call) => call[0] === "create"), false);
});

test("rejects Quality Gate output exceeding the GitHub annotation limit", async () => {
  const h = harness();
  const publisher = await h.publisher;
  await assert.rejects(() => publisher.publish({
    ...input("success"),
    qualityGate: {
      passed: true,
      output: {
        title: "Quality Gate aprovado",
        summary: "Summary",
        annotations: Array.from({ length: 51 }, () => ({
          path: "src/app.py",
          start_line: 1,
          end_line: 1,
          annotation_level: "notice",
          title: "RULE",
          message: "Finding"
        }))
      }
    }
  }), /exceeds GitHub limits/);
});

test("does not attach a Quality Gate result to a superseded pull request head", async () => {
  const h = harness();
  const publisher = await h.publisher;
  await assert.rejects(() => publisher.publish({
    ...input("success"),
    currentHeadSha: "b".repeat(40),
    qualityGate: {
      passed: true,
      output: { title: "Quality Gate aprovado", summary: "Passed." }
    }
  }), /must match the current terminal job result/);
  assert.equal(h.calls.some((call) => call[0] === "create"), false);
});

test("rejects unsafe paths in publisher-supplied annotations", async () => {
  const h = harness();
  const publisher = await h.publisher;
  await assert.rejects(() => publisher.publish({
    ...input("success"),
    qualityGate: {
      passed: true,
      output: {
        title: "Quality Gate aprovado",
        summary: "Summary",
        annotations: [{
          path: "../outside.py",
          start_line: 1,
          end_line: 1,
          annotation_level: "failure",
          title: "RULE",
          message: "Finding"
        }]
      }
    }
  }), /annotation is malformed/);
});

test("publishes an operational lease-expiry failure without Quality Gate output", async () => {
  const h = harness();
  const publisher = await h.publisher;
  const result = await publisher.publish({
    ...input("failure"),
    terminalReason: "lease_expired"
  });
  assert.equal(result.status, "completed");
  assert.equal(result.conclusion, "failure");
  const authorization = h.calls.find(call => call[0] === "authorize");
  assert.equal(authorization[1], "terminal");
  assert.equal(authorization[2].terminalReason, "lease_expired");
  const update = h.calls.find(call => call[0] === "update");
  assert.match(update[1].payload.output.summary, /orchestration job ended in failure/i);
});

test("rejects operational lease-expiry reason on a success or with Quality Gate output", async () => {
  const h = harness();
  const publisher = await h.publisher;
  await assert.rejects(() => publisher.publish({
    ...input("success"),
    terminalReason: "lease_expired"
  }), /Operational terminal reason/);
  assert.equal(h.calls.some(call => call[0] === "create"), false);
});


test("rejects a Check Run update response with mismatched remote correlation", async () => {
  const transport = {
    async findByExternalId() { return undefined; },
    async create({ payload }) {
      return { id: 701, name: payload.name, head_sha: payload.head_sha,
        external_id: payload.external_id, status: "queued" };
    },
    async getById() {
      return { id: 701, name: "Universal CI/CD", head_sha: sha,
        external_id: "universal-cicd:11:22:7:" + sha, status: "queued" };
    },
    async update({ checkRunId, payload }) {
      return { id: checkRunId, name: "Universal CI/CD", head_sha: "b".repeat(40),
        external_id: "universal-cicd:11:22:7:" + sha, ...payload };
    }
  };
  const store = {
    async withPublicationLock(_key, work) { return work(); },
    async getCheckRunId() { return undefined; },
    async saveCheckRunId() {}
  };
  const authorizer = { async canPublish() { return true; } };
  const { CheckRunPublisher } = await publisherModule;
  const strictPublisher = new CheckRunPublisher(transport, store, authorizer);
  await assert.rejects(() => strictPublisher.publish(input()), /correlation does not match/);
});

test("rejects a Check Run update response that does not reach the requested lifecycle", async () => {
  const transport = {
    async findByExternalId() { return undefined; },
    async create({ payload }) {
      return { id: 702, name: payload.name, head_sha: payload.head_sha,
        external_id: payload.external_id, status: "queued" };
    },
    async getById() {
      return { id: 702, name: "Universal CI/CD", head_sha: sha,
        external_id: "universal-cicd:11:22:7:" + sha, status: "queued" };
    },
    async update({ checkRunId }) {
      return { id: checkRunId, name: "Universal CI/CD", head_sha: sha,
        external_id: "universal-cicd:11:22:7:" + sha, status: "queued" };
    }
  };
  const store = {
    async withPublicationLock(_key, work) { return work(); },
    async getCheckRunId() { return undefined; },
    async saveCheckRunId() {}
  };
  const authorizer = { async canPublish() { return true; } };
  const { CheckRunPublisher } = await publisherModule;
  const strictPublisher = new CheckRunPublisher(transport, store, authorizer);
  await assert.rejects(() => strictPublisher.publish(input("success")), /does not match the requested lifecycle/);
});


test("accepts a completed Check Run only when its annotations also match the retry", async () => {
  const annotations = [{
    path: "src/app.py",
    start_line: 8,
    end_line: 8,
    annotation_level: "notice",
    title: "STYLE001",
    message: "Consider simplifying this expression."
  }];
  const h = harness({
    current: {
      id: 324,
      name: "Universal CI/CD",
      head_sha: sha,
      external_id: "universal-cicd:11:22:7:" + sha,
      status: "completed",
      conclusion: "success",
      output: {
        title: "Quality Gate aprovado",
        summary: "No blocking findings.",
        annotations
      }
    }
  });
  const publisher = await h.publisher;
  const result = await publisher.publish({
    ...input("success"),
    qualityGate: {
      passed: true,
      output: {
        title: "Quality Gate aprovado",
        summary: "No blocking findings.",
        annotations
      }
    }
  });
  assert.equal(result.status, "completed");
  assert.equal(h.calls.some(call => call[0] === "update"), false);
});

test("rejects a completed Check Run with matching summary but stale annotations", async () => {
  const h = harness({
    current: {
      id: 325,
      name: "Universal CI/CD",
      head_sha: sha,
      external_id: "universal-cicd:11:22:7:" + sha,
      status: "completed",
      conclusion: "success",
      output: {
        title: "Quality Gate aprovado",
        summary: "No blocking findings.",
        annotations: [{
          path: "src/old.py",
          start_line: 2,
          end_line: 2,
          annotation_level: "notice",
          title: "OLD001",
          message: "An outdated finding."
        }]
      }
    }
  });
  const publisher = await h.publisher;
  await assert.rejects(() => publisher.publish({
    ...input("success"),
    qualityGate: {
      passed: true,
      output: {
        title: "Quality Gate aprovado",
        summary: "No blocking findings.",
        annotations: [{
          path: "src/new.py",
          start_line: 8,
          end_line: 8,
          annotation_level: "notice",
          title: "NEW001",
          message: "The current finding."
        }]
      }
    }
  }), /output does not match the requested publication/);
  assert.equal(h.calls.some(call => call[0] === "update"), false);
});

test("rejects a completed Check Run when expected annotations are absent remotely", async () => {
  const h = harness({
    current: {
      id: 326,
      name: "Universal CI/CD",
      head_sha: sha,
      external_id: "universal-cicd:11:22:7:" + sha,
      status: "completed",
      conclusion: "success",
      output: {
        title: "Quality Gate aprovado",
        summary: "No blocking findings."
      }
    }
  });
  const publisher = await h.publisher;
  await assert.rejects(() => publisher.publish({
    ...input("success"),
    qualityGate: {
      passed: true,
      output: {
        title: "Quality Gate aprovado",
        summary: "No blocking findings.",
        annotations: [{
          path: "src/app.py",
          start_line: 8,
          end_line: 8,
          annotation_level: "notice",
          title: "STYLE001",
          message: "Current finding."
        }]
      }
    }
  }), /output does not match the requested publication/);
});
