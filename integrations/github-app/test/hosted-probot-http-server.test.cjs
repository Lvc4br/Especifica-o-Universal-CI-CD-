const test = require("node:test");
const assert = require("node:assert/strict");

test("hosted Probot HTTP server serves middleware and closes on AbortSignal", async () => {
  const { runHostedProbotHttpServer } = await import("../dist/hosted-probot-http-server.js");
  const controller = new AbortController();
  let listening;
  const addressReady = new Promise(resolve => { listening = resolve; });
  const app = {
    async getNodeMiddleware(options) {
      assert.deepEqual(options, undefined);
      return (_request, response) => {
        response.writeHead(202, { "content-type": "text/plain" });
        response.end("webhook adapter ready");
        return true;
      };
    }
  };
  const running = runHostedProbotHttpServer({
    app, signal: controller.signal, host: "127.0.0.1", port: 0,
    onListening: listening
  });
  const address = await addressReady;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const health = await fetch(`${baseUrl}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "alive" });
  const ready = await fetch(`${baseUrl}/readyz`);
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { status: "ready" });
  const response = await fetch(`${baseUrl}/api/github/webhooks`);
  assert.equal(response.status, 202);
  assert.equal(await response.text(), "webhook adapter ready");
  controller.abort();
  assert.deepEqual(await running, address);
});

test("hosted Probot HTTP server does not initialize or listen after prior cancellation", async () => {
  const { runHostedProbotHttpServer } = await import("../dist/hosted-probot-http-server.js");
  const controller = new AbortController();
  controller.abort();
  let initialized = false;
  const result = await runHostedProbotHttpServer({
    app: { async getNodeMiddleware() { initialized = true; return () => true; } },
    signal: controller.signal
  });
  assert.equal(result, undefined);
  assert.equal(initialized, false);
});

test("hosted Probot HTTP server rejects invalid port before creating middleware", async () => {
  const { runHostedProbotHttpServer } = await import("../dist/hosted-probot-http-server.js");
  let initialized = false;
  await assert.rejects(runHostedProbotHttpServer({
    app: { async getNodeMiddleware() { initialized = true; return () => true; } },
    signal: new AbortController().signal,
    port: 65536
  }), /HTTP host and port are invalid/);
  assert.equal(initialized, false);
});

test("hosted Probot HTTP server rejects invalid health paths before listening", async () => {
  const { runHostedProbotHttpServer } = await import("../dist/hosted-probot-http-server.js");
  let initialized = false;
  await assert.rejects(runHostedProbotHttpServer({
    app: { async getNodeMiddleware() { initialized = true; return () => true; } },
    signal: new AbortController().signal,
    healthPath: "/healthz?secret=1"
  }), /HTTP host and port are invalid/);
  assert.equal(initialized, false);
});


test("hosted Probot HTTP server closes the listener when the listening callback throws", async () => {
  const { runHostedProbotHttpServer } = await import("../dist/hosted-probot-http-server.js");
  await assert.rejects(runHostedProbotHttpServer({
    app: { async getNodeMiddleware() { return () => true; } },
    signal: new AbortController().signal,
    host: "127.0.0.1",
    port: 0,
    onListening() { throw new Error("readiness publisher failed"); }
  }), /readiness publisher failed/);
});
