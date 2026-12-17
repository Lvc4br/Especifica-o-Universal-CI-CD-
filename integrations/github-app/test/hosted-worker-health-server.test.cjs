const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");

test("worker health server exposes liveness and readiness and closes on shutdown", async () => {
  const { runHostedWorkerHealthServer } = await import("../dist/hosted-worker-health-server.js");
  const controller = new AbortController();
  let address;
  const running = runHostedWorkerHealthServer({
    signal: controller.signal,
    host: "127.0.0.1",
    port: 0,
    onListening(value) { address = value; }
  });
  while (!address) await once(setImmediate, "callback").catch(() => undefined);
  const base = "http://127.0.0.1:" + address.port;
  const health = await fetch(base + "/healthz");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "alive" });
  const ready = await fetch(base + "/readyz");
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { status: "ready" });
  controller.abort();
  await running;
  await assert.rejects(fetch(base + "/healthz"));
});

test("worker health server rejects duplicate probe paths", async () => {
  const { runHostedWorkerHealthServer } = await import("../dist/hosted-worker-health-server.js");
  await assert.rejects(runHostedWorkerHealthServer({
    signal: new AbortController().signal,
    healthPath: "/probe",
    readinessPath: "/probe"
  }), /probe paths are invalid/);
});
