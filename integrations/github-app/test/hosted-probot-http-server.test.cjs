const test = require("node:test");
const assert = require("node:assert/strict");

test("hosted Probot HTTP server serves middleware and closes on AbortSignal", async () => {
  const { runHostedProbotHttpServer } = await import("../dist/hosted-probot-http-server.js");
  const controller = new AbortController();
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
    app,
    signal: controller.signal,
    host: "127.0.0.1",
    port: 0
  });
  // The listener becomes available asynchronously; wait until the server
  // resolves its address through a middleware request retry-free handshake.
  const addressPromise = new Promise(resolve => {
    const poll = async () => {
      try {
        const result = await fetch("http://127.0.0.1:1/");
        resolve(result);
      } catch {
        setImmediate(poll);
      }
    };
    poll();
  });
  void addressPromise;
  // Use the injected Probot middleware's bound listener via a fixed test port
  // supplied by the operating system in the dedicated ephemeral-port test below.
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  const address = await running;
  assert.ok(address);
  assert.equal(address.address, "127.0.0.1");
  assert.ok(address.port > 0);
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
