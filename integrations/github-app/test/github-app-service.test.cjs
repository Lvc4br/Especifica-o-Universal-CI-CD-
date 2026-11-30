const test = require("node:test");
const assert = require("node:assert/strict");
const serviceModule = import("../dist/github-app-service.js");
const runtimeModule = import("../dist/github-app-worker-runtime.js");
const reconciliationRuntimeModule = import("../dist/terminal-check-run-reconciliation-runtime.js");

function webhookOptions(onClose = () => {}) {
  return {
    pool: { async connect() { throw new Error("no database access expected in this test"); } },
    async getWebhookSecret() { return "test-secret"; },
    async closePool() { onClose(); }
  };
}

test("composes webhook service without automatically starting the worker", async () => {
  const { createGitHubAppService } = await serviceModule;
  const { GitHubAppWorkerRuntime } = await runtimeModule;
  let calls = 0;
  const workerRuntime = new GitHubAppWorkerRuntime({
    worker: { async processNext() { calls += 1; return { status: "idle" }; } },
    idlePollIntervalMs: 10
  });
  const service = await createGitHubAppService({ webhook: webhookOptions(), workerRuntime });
  assert.equal(typeof service.handler, "function");
  assert.equal(service.getHealth().state, "ready");
  assert.equal(service.getHealth().worker.state, "stopped");
  assert.equal(service.getHealth().workerRunning, false);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(calls, 0);
  await service.shutdown();
});

test("starts worker only through explicit activation and stops it before webhook pool", async () => {
  const { createGitHubAppService } = await serviceModule;
  const { GitHubAppWorkerRuntime } = await runtimeModule;
  let workerCalls = 0;
  let poolClosed = false;
  const workerRuntime = new GitHubAppWorkerRuntime({
    worker: { async processNext() { workerCalls += 1; return { status: "idle" }; } },
    idlePollIntervalMs: 10
  });
  const service = await createGitHubAppService({
    webhook: webhookOptions(() => { poolClosed = true; }),
    workerRuntime
  });
  service.startWorker();
  service.startWorker();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(workerCalls >= 1);
  assert.equal(service.getHealth().workerRunning, true);
  await service.shutdown();
  assert.equal(service.getHealth().state, "stopped");
  assert.equal(service.getHealth().worker.state, "stopped");
  assert.equal(poolClosed, true);
});

test("shutdown waits for an active worker cycle before closing the webhook pool", async () => {
  const { createGitHubAppService } = await serviceModule;
  const { GitHubAppWorkerRuntime } = await runtimeModule;
  let release;
  let poolClosed = false;
  const active = new Promise(resolve => { release = resolve; });
  const workerRuntime = new GitHubAppWorkerRuntime({
    worker: { async processNext() { await active; return { status: "idle" }; } },
    idlePollIntervalMs: 10
  });
  const service = await createGitHubAppService({
    webhook: webhookOptions(() => { poolClosed = true; }),
    workerRuntime
  });
  service.startWorker();
  await Promise.resolve();
  const stopping = service.shutdown();
  await Promise.resolve();
  assert.equal(poolClosed, false);
  release();
  await stopping;
  assert.equal(poolClosed, true);
  assert.equal(service.getHealth().state, "stopped");
});

test("rejects worker activation after shutdown and makes shutdown idempotent", async () => {
  const { createGitHubAppService } = await serviceModule;
  const { GitHubAppWorkerRuntime } = await runtimeModule;
  const workerRuntime = new GitHubAppWorkerRuntime({
    worker: { async processNext() { return { status: "idle" }; } }
  });
  const service = await createGitHubAppService({ webhook: webhookOptions(), workerRuntime });
  await Promise.all([service.shutdown(), service.shutdown()]);
  assert.throws(() => service.startWorker(), /not ready/);
  assert.equal(service.getHealth().state, "stopped");
});

test("validates required worker runtime before creating webhook resources", async () => {
  const { createGitHubAppService } = await serviceModule;
  await assert.rejects(() => createGitHubAppService({
    webhook: webhookOptions(),
    workerRuntime: {}
  }), /worker runtime/);
});

test("starts terminal reconciliation only through explicit activation", async () => {
  const { createGitHubAppService } = await serviceModule;
  const { GitHubAppWorkerRuntime } = await runtimeModule;
  const { TerminalCheckRunReconciliationRuntime } = await reconciliationRuntimeModule;
  let reconciliations = 0;
  const workerRuntime = new GitHubAppWorkerRuntime({
    worker: { async processNext() { return { status: "idle" }; } },
    idlePollIntervalMs: 100
  });
  const reconciliationRuntime = new TerminalCheckRunReconciliationRuntime({
    reconciler: {
      async reconcileBatch() {
        reconciliations += 1;
        return { attempted: 0, published: 0, failed: 0, failedJobIds: [] };
      }
    },
    idlePollIntervalMs: 100
  });
  const service = await createGitHubAppService({
    webhook: webhookOptions(), workerRuntime, reconciliationRuntime
  });
  assert.equal(service.getHealth().reconciliation.state, "stopped");
  assert.equal(service.getHealth().reconciliationRunning, false);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(reconciliations, 0);
  service.startReconciliation();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(reconciliations, 1);
  assert.equal(service.getHealth().worker.state, "stopped");
  assert.equal(service.getHealth().reconciliationRunning, true);
  await service.shutdown();
  assert.equal(service.getHealth().reconciliation.state, "stopped");
});

test("shutdown orders worker, reconciliation, then webhook resources", async () => {
  const { createGitHubAppService } = await serviceModule;
  const events = [];
  const workerRuntime = {
    start() { events.push("worker-start"); },
    async stop() { events.push("worker-stop"); },
    getHealth() { return { state: "stopped", activeCycle: false, cyclesCompleted: 0, consecutiveErrors: 0 }; }
  };
  const reconciliationRuntime = {
    start() { events.push("reconciliation-start"); },
    async stop() { events.push("reconciliation-stop"); },
    getHealth() { return { state: "stopped", activeCycle: false, cyclesCompleted: 0, consecutiveErrors: 0 }; }
  };
  const service = await createGitHubAppService({
    webhook: webhookOptions(() => events.push("webhook-close")),
    workerRuntime,
    reconciliationRuntime
  });
  service.startWorker();
  service.startReconciliation();
  await service.shutdown();
  assert.deepEqual(events, [
    "worker-start", "reconciliation-start",
    "worker-stop", "reconciliation-stop", "webhook-close"
  ]);
});

test("rejects reconciliation activation when it is not configured", async () => {
  const { createGitHubAppService } = await serviceModule;
  const { GitHubAppWorkerRuntime } = await runtimeModule;
  const workerRuntime = new GitHubAppWorkerRuntime({
    worker: { async processNext() { return { status: "idle" }; } }
  });
  const service = await createGitHubAppService({ webhook: webhookOptions(), workerRuntime });
  assert.throws(() => service.startReconciliation(), /not configured/);
  await service.shutdown();
});
