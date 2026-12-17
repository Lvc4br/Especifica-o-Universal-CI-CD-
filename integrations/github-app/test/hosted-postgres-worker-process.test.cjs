const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

test("hosted worker process forwards OS shutdown before opening PostgreSQL", async () => {
  const { runHostedPostgresSandboxWorkerProcess } = await import("../dist/hosted-postgres-worker-process.js");
  const source = new EventEmitter();
  let poolConstructions = 0;
  class Pool { constructor() { poolConstructions += 1; } }
  const running = runHostedPostgresSandboxWorkerProcess({
    env: {}, Pool,
    app: { async auth() { throw new Error("must not mint a token"); } },
    worker: {}, source
  });
  source.emit("SIGTERM");
  assert.equal(await running, undefined);
  assert.equal(poolConstructions, 0);
  assert.equal(source.listenerCount("SIGINT"), 0);
  assert.equal(source.listenerCount("SIGTERM"), 0);
});

test("hosted worker process validates required role composition", async () => {
  const { runHostedPostgresSandboxWorkerProcess } = await import("../dist/hosted-postgres-worker-process.js");
  await assert.rejects(
    runHostedPostgresSandboxWorkerProcess({ env: {}, Pool: class {}, app: undefined, worker: {} }),
    /Probot app and worker configuration/
  );
});
