const test = require("node:test");
const assert = require("node:assert/strict");
const workerModule = import("../dist/github-app-job-worker.js");

const sha = "a".repeat(40);
const job = {
  id: "123:456:owner/repo:7:" + sha,
  installationId: 123,
  repositoryId: 456,
  repository: "owner/repo",
  pullRequestNumber: 7,
  headSha: sha,
  state: "running",
  createdAt: "2026-11-29T20:00:00.000Z",
  updatedAt: "2026-11-29T20:01:00.000Z",
  leaseOwner: "worker-1",
  leaseExpiresAt: "2026-11-29T20:02:00.000Z",
  leaseGeneration: 4,
  attemptCount: 1
};
const repository = { installationId: 123, repositoryId: 456, currentHeadSha: sha };
const capabilities = {
  isolation: "container", network: "disabled", secrets: "none", workspace: "ephemeral-copy"
};
function makeDependencies(overrides = {}) {
  const events = [];
  const store = {
    async claimNextQueuedJob() { events.push("claim"); return job; },
    async renewJobLease() { events.push("renew"); return true; },
    async completeJob(input) { events.push("complete:" + input.state); return true; },
    ...overrides.store
  };
  const publisher = {
    async publish(input) { events.push("publish:" + input.job.state); return {}; }
  };
  const provider = {
    capabilities,
    async execute(input) {
      events.push("execute");
      return { state: "success" };
    },
    ...overrides.provider
  };
  const options = {
    workerId: "worker-1",
    leaseStore: store,
    repositoryContextResolver: {
      async resolve() { events.push("resolve"); return repository; },
      ...overrides.resolver
    },
    publisherFactory: {
      create(id) { events.push("publisher:" + id); return publisher; }
    },
    executionProvider: provider,
    leaseDurationSeconds: 6,
    heartbeatIntervalMs: 100,
    now: () => new Date("2026-11-29T20:01:00.000Z")
  };
  return { options, events, store, publisher, provider };
}

test("processes one leased job through Check Run lifecycle and isolated provider", async () => {
  const { GitHubAppJobWorker } = await workerModule;
  const deps = makeDependencies();
  const worker = new GitHubAppJobWorker(deps.options);
  const result = await worker.processNext();
  assert.deepEqual(result, { status: "completed", jobId: job.id, state: "success" });
  assert.deepEqual(deps.events, [
    "claim", "resolve", "publisher:123", "publish:running", "execute", "resolve", "complete:success", "publisher:123", "publish:success"
  ]);
});

test("does not execute when the PR head has been superseded", async () => {
  const { GitHubAppJobWorker } = await workerModule;
  const deps = makeDependencies({
    resolver: { async resolve() { return { ...repository, currentHeadSha: "b".repeat(40) }; } }
  });
  const worker = new GitHubAppJobWorker(deps.options);
  const result = await worker.processNext();
  assert.deepEqual(result, { status: "stale-head", jobId: job.id });
  assert.ok(deps.events.includes("complete:cancelled"));
  assert.ok(deps.events.includes("publish:cancelled"));
  assert.equal(deps.events.includes("execute"), false);
});

test("does not execute if publishing the in-progress Check Run fails", async () => {
  const { GitHubAppJobWorker } = await workerModule;
  const deps = makeDependencies();
  deps.options.publisherFactory = {
    create() { return { async publish() { throw new Error("Checks permission missing"); } }; }
  };
  const worker = new GitHubAppJobWorker(deps.options);
  const result = await worker.processNext();
  assert.deepEqual(result, { status: "retryable-failure", jobId: job.id, stage: "check-run-running" });
  assert.equal(deps.events.includes("execute"), false);
  assert.equal(deps.events.some(x => x.startsWith("complete:")), false);
});

test("fails closed when lease ownership is lost during execution", async () => {
  const { GitHubAppJobWorker } = await workerModule;
  const deps = makeDependencies({
    store: { async renewJobLease() { return false; } },
    provider: {
      async execute({ signal }) {
        await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
        return { state: "success" };
      }
    }
  });
  deps.options.heartbeatIntervalMs = 100;
  const worker = new GitHubAppJobWorker(deps.options);
  // Force a heartbeat quickly by using a short but valid lease.
  deps.options.heartbeatIntervalMs = 100;
  const result = await worker.processNext();
  assert.deepEqual(result, { status: "lease-lost", jobId: job.id });
  assert.equal(deps.events.some(x => x.startsWith("complete:")), false);
});

test("requires an isolated execution provider and validates configuration", async () => {
  const { GitHubAppJobWorker } = await workerModule;
  const deps = makeDependencies({ provider: { capabilities: { ...capabilities, network: "enabled" } } });
  assert.throws(() => new GitHubAppJobWorker(deps.options), /isolated provider/);
  const valid = makeDependencies();
  assert.throws(() => new GitHubAppJobWorker({ ...valid.options, heartbeatIntervalMs: 3_000 }), /heartbeatIntervalMs/);
});

test("returns idle when there is no queued job", async () => {
  const { GitHubAppJobWorker } = await workerModule;
  const deps = makeDependencies({ store: { async claimNextQueuedJob() { return undefined; } } });
  const worker = new GitHubAppJobWorker(deps.options);
  assert.deepEqual(await worker.processNext(), { status: "idle" });
});

test("rejects a malformed lease before resolving repository context or executing", async () => {
  const { GitHubAppJobWorker } = await workerModule;
  const deps = makeDependencies({
    store: { async claimNextQueuedJob() { return { ...job, leaseOwner: "other-worker" }; } }
  });
  const worker = new GitHubAppJobWorker(deps.options);
  await assert.rejects(worker.processNext(), /lease is invalid/);
  assert.equal(deps.events.includes("resolve"), false);
  assert.equal(deps.events.includes("execute"), false);
});

test("does not publish terminal state when the fencing-token completion fails", async () => {
  const { GitHubAppJobWorker } = await workerModule;
  const deps = makeDependencies({
    store: { async completeJob() { deps.events.push("complete:rejected"); return false; } }
  });
  const worker = new GitHubAppJobWorker(deps.options);
  const result = await worker.processNext();
  assert.deepEqual(result, { status: "lease-lost", jobId: job.id });
  assert.ok(deps.events.includes("execute"));
  assert.equal(deps.events.includes("publish:success"), false);
});

test("revalidates PR head after execution and cancels a result for a superseded commit", async () => {
  const { GitHubAppJobWorker } = await workerModule;
  let resolutions = 0;
  const deps = makeDependencies({
    resolver: {
      async resolve() {
        resolutions += 1;
        return resolutions === 1
          ? repository
          : { ...repository, currentHeadSha: "b".repeat(40) };
      }
    }
  });
  const worker = new GitHubAppJobWorker(deps.options);
  const result = await worker.processNext();
  assert.deepEqual(result, { status: "stale-head", jobId: job.id });
  assert.equal(resolutions, 2);
  assert.ok(deps.events.includes("complete:cancelled"));
  assert.ok(deps.events.includes("publish:cancelled"));
  assert.equal(deps.events.includes("publish:success"), false);
});

test("rejects a resolver context from a different installation before publishing or executing", async () => {
  const { GitHubAppJobWorker } = await workerModule;
  const deps = makeDependencies({
    resolver: { async resolve() { return { ...repository, installationId: 999 }; } }
  });
  const worker = new GitHubAppJobWorker(deps.options);
  const result = await worker.processNext();
  assert.deepEqual(result, {
    status: "retryable-failure", jobId: job.id, stage: "repository-context"
  });
  assert.equal(deps.events.some(event => event.startsWith("publisher:")), false);
  assert.equal(deps.events.includes("execute"), false);
});

test("rejects a claimed job whose ID does not encode its persisted installation scope", async () => {
  const { GitHubAppJobWorker } = await workerModule;
  const deps = makeDependencies({
    store: { async claimNextQueuedJob() { return { ...job, installationId: 999 }; } }
  });
  const worker = new GitHubAppJobWorker(deps.options);
  await assert.rejects(worker.processNext(), /lease is invalid/);
  assert.equal(deps.events.includes("resolve"), false);
  assert.equal(deps.events.includes("execute"), false);
});
