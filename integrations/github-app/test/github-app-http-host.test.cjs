const test = require("node:test");
const assert = require("node:assert/strict");
const hostModule = import("../dist/github-app-http-host.js");
const runtimeModule = import("../dist/github-app-worker-runtime.js");

async function options(onClose = () => {}) {
  const { GitHubAppWorkerRuntime } = await runtimeModule;
  return {
    webhook: {
      pool: { async connect() { throw new Error("no database access expected"); } },
      async getWebhookSecret() { return "test-secret"; },
      async closePool() { onClose(); }
    },
    workerRuntime: new GitHubAppWorkerRuntime({
      worker: { async processNext() { return { status: "idle" }; } },
      idlePollIntervalMs: 100
    })
  };
}

test("constructs without listening and requires explicit bind options", async () => {
  const { createGitHubAppHttpHost } = await hostModule;
  const host = await createGitHubAppHttpHost(await options());
  assert.equal(host.getHealth().state, "created");
  await assert.rejects(() => host.listen({ port: -1, host: "127.0.0.1" }), /port/);
  await host.close();
  assert.equal(host.getHealth().state, "closed");
});

test("listens on an explicitly selected ephemeral loopback port and closes gracefully", async () => {
  const { createGitHubAppHttpHost } = await hostModule;
  let poolClosed = false;
  const host = await createGitHubAppHttpHost(await options(() => { poolClosed = true; }));
  const address = await host.listen({ port: 0, host: "127.0.0.1" });
  assert.ok(address.port > 0);
  assert.equal(host.getHealth().state, "listening");
  assert.equal(host.getHealth().address.port, address.port);
  await host.close();
  assert.equal(host.getHealth().state, "closed");
  assert.equal(poolClosed, true);
});

test("background services cannot start before the HTTP listener is ready", async () => {
  const { createGitHubAppHttpHost } = await hostModule;
  const host = await createGitHubAppHttpHost(await options());
  assert.throws(() => host.startWorker(), /must be listening/);
  assert.throws(() => host.startReconciliation(), /must be listening/);
  await host.close();
});

test("close is idempotent and host cannot listen after close", async () => {
  const { createGitHubAppHttpHost } = await hostModule;
  const host = await createGitHubAppHttpHost(await options());
  await Promise.all([host.close(), host.close()]);
  await assert.rejects(() => host.listen({ port: 0, host: "127.0.0.1" }), /only listen once/);
});

test("validates host bind address and requires reconciliation configuration before activation", async () => {
  const { createGitHubAppHttpHost } = await hostModule;
  const host = await createGitHubAppHttpHost(await options());
  await assert.rejects(() => host.listen({ port: 0, host: "bad\nhost" }), /host/);
  await host.listen({ port: 0, host: "127.0.0.1" });
  assert.throws(() => host.startReconciliation(), /not configured/);
  await host.close();
});

test("serializes concurrent listen calls and lets close win a startup race", async () => {
  const { createGitHubAppHttpHost } = await hostModule;
  const host = await createGitHubAppHttpHost(await options());
  const firstListen = host.listen({ port: 0, host: "127.0.0.1" });
  await assert.rejects(
    () => host.listen({ port: 0, host: "127.0.0.1" }),
    /only listen once/
  );
  const closing = host.close();
  await firstListen;
  await closing;
  assert.equal(host.getHealth().state, "closed");
  assert.equal(host.getHealth().address, undefined);
});

test("validates bounded HTTP request, header and keep-alive timeouts before service creation", async () => {
  const { createGitHubAppHttpHost } = await hostModule;
  const base = await options();
  await assert.rejects(() => createGitHubAppHttpHost({ ...base, requestTimeoutMs: 500 }), /requestTimeoutMs/);
  await assert.rejects(() => createGitHubAppHttpHost({ ...base, headersTimeoutMs: 40_000 }), /headersTimeoutMs/);
  await assert.rejects(() => createGitHubAppHttpHost({ ...base, keepAliveTimeoutMs: 500 }), /keepAliveTimeoutMs/);
});
