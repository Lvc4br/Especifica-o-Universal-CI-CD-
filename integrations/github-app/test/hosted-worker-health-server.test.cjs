const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");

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
  while (!address) await new Promise(resolve => setImmediate(resolve));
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


test("worker health server bounds shutdown when a probe client keeps a connection open", async () => {
  const { runHostedWorkerHealthServer } = await import("../dist/hosted-worker-health-server.js");
  const controller = new AbortController();
  let address;
  const running = runHostedWorkerHealthServer({
    signal: controller.signal,
    host: "127.0.0.1",
    port: 0,
    shutdownTimeoutMs: 50,
    onListening(value) { address = value; }
  });
  while (!address) await new Promise(resolve => setImmediate(resolve));
  const socket = net.createConnection({ host: "127.0.0.1", port: address.port });
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const socketClosed = new Promise(resolve => socket.once("close", resolve));
  controller.abort();
  await Promise.race([
    Promise.all([running, socketClosed]),
    new Promise((_, reject) => setTimeout(() => reject(new Error("health server shutdown exceeded its bound")), 1000))
  ]);
  assert.equal(socket.destroyed, true);
});

test("worker health server validates the bounded shutdown timeout", async () => {
  const { runHostedWorkerHealthServer } = await import("../dist/hosted-worker-health-server.js");
  await assert.rejects(runHostedWorkerHealthServer({
    signal: new AbortController().signal,
    shutdownTimeoutMs: 300_001
  }), /host, port or probe paths are invalid/);
});
