const test = require("node:test");
const assert = require("node:assert/strict");
const { handleWorkerHttpRequest } = require("../dist/worker-http-router.js");

test("unknown worker route is not exposed", async () => {
  const response = await handleWorkerHttpRequest(
    new Request("https://worker.example.invalid/not-a-route", { method: "POST" }),
    {}
  );
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { status: "error", code: "not_found" });
});

test("heartbeat route requires HTTPS", async () => {
  const response = await handleWorkerHttpRequest(
    new Request("http://worker.example.invalid/api/uci/workers/heartbeat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId: "job-1", leaseGeneration: 1 })
    }),
    { heartbeat: {}, artifact: {} }
  );
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { status: "error", code: "invalid_route" });
});

test("heartbeat route rejects missing authentication before invoking dependencies", async () => {
  const response = await handleWorkerHttpRequest(
    new Request("https://worker.example.invalid/api/uci/workers/heartbeat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId: "job-1", leaseGeneration: 1 })
    }),
    { heartbeat: {}, artifact: {} }
  );
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { status: "error", code: "unauthorized" });
});

test("heartbeat route rejects query-string route variants", async () => {
  const response = await handleWorkerHttpRequest(
    new Request("https://worker.example.invalid/api/uci/workers/heartbeat?extend=9999", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jobId: "job-1", leaseGeneration: 1 })
    }),
    { heartbeat: {}, artifact: {} }
  );
  assert.equal(response.status, 400);
});
