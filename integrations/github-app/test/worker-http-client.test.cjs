const test = require("node:test");
const assert = require("node:assert/strict");
const clientModule = import("../dist/worker-http-client.js");
const heartbeatModule = import("../dist/worker-heartbeat-client.js");
const artifactModule = import("../dist/worker-artifact-client.js");

function response(status, payload, headers = { "content-type": "application/json; charset=utf-8" }) {
  return new Response(JSON.stringify(payload), { status, headers });
}

test("heartbeat transport posts the exact signed bytes to the fixed HTTPS route", async () => {
  const [{ createFetchWorkerHeartbeatTransport }, { signWorkerHeartbeatRequest }] =
    await Promise.all([clientModule, heartbeatModule]);
  const request = signWorkerHeartbeatRequest({
    workerId: "worker-a",
    secret: "s".repeat(48),
    jobId: "job-1",
    leaseGeneration: 2,
    now: () => 1_800_000_000_000
  });
  let called;
  const transport = createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example",
    fetch: async (url, init) => {
      called = { url: String(url), init };
      return response(200, {
        status: "renewed",
        leaseExpiresAt: "2026-12-12T21:00:00.000Z",
        serverNow: "2026-12-12T20:58:00.000Z",
        leaseGeneration: 2
      });
    }
  });
  const controller = new AbortController();
  assert.deepEqual(await transport.post(request, controller.signal), {
    status: "renewed",
    leaseExpiresAt: "2026-12-12T21:00:00.000Z",
    serverNow: "2026-12-12T20:58:00.000Z",
    leaseGeneration: 2
  });
  assert.equal(called.url, "https://worker.example/api/uci/workers/heartbeat");
  assert.equal(called.init.method, "POST");
  assert.equal(called.init.redirect, "error");
  assert.equal(called.init.cache, "no-store");
  assert.ok(called.init.signal instanceof AbortSignal);
  assert.notEqual(called.init.signal, controller.signal);
  assert.ok(called.init.body instanceof ArrayBuffer);
  assert.deepEqual(Buffer.from(called.init.body), request.rawBody);
  assert.equal(called.init.headers["x-uci-worker-signature"], request.signature);
});

test("heartbeat transport accepts only explicit stale/replay conflicts", async () => {
  const [{ createFetchWorkerHeartbeatTransport }, { signWorkerHeartbeatRequest }] =
    await Promise.all([clientModule, heartbeatModule]);
  const request = signWorkerHeartbeatRequest({
    workerId: "worker-a", secret: "s".repeat(48), jobId: "job-1", leaseGeneration: 2
  });
  const transport = createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example",
    fetch: async () => response(409, { status: "stale" })
  });
  assert.deepEqual(await transport.post(request), { status: "stale" });
});

test("artifact transport returns accepted/duplicate and fenced conflict statuses", async () => {
  const [{ createFetchWorkerArtifactTransport }, { signWorkerArtifactRequest }] =
    await Promise.all([clientModule, artifactModule]);
  const request = signWorkerArtifactRequest({
    workerId: "worker-a",
    secret: "s".repeat(48),
    rawBody: Buffer.from(JSON.stringify({ schemaVersion: "1.0" }))
  });
  let status = 202;
  const controller = new AbortController();
  const transport = createFetchWorkerArtifactTransport({
    baseUrl: "https://worker.example",
    fetch: async (url, init) => {
      assert.equal(String(url), "https://worker.example/api/v1/worker/artifacts");
      assert.equal(init.redirect, "error");
      assert.ok(init.signal instanceof AbortSignal);
      assert.notEqual(init.signal, controller.signal);
      assert.ok(init.body instanceof ArrayBuffer);
      assert.deepEqual(Buffer.from(init.body), request.rawBody);
      return response(status, { status: status === 202 ? "accepted" : "superseded" });
    }
  });
  assert.equal(await transport.submit(request, controller.signal), "accepted");
  status = 409;
  assert.equal(await transport.submit(request, controller.signal), "superseded");
});

test("worker HTTP transports reject insecure or path-bearing base URLs", async () => {
  const { createFetchWorkerHeartbeatTransport } = await clientModule;
  for (const baseUrl of [
    "http://worker.example",
    "https://user:pass@worker.example",
    "https://worker.example/api",
    "https://worker.example?token=x",
    "https://worker.example/#fragment"
  ]) {
    assert.throws(() => createFetchWorkerHeartbeatTransport({ baseUrl }), /HTTPS origin/);
  }
});

test("worker HTTP transports reject oversized and malformed endpoint responses", async () => {
  const [{ createFetchWorkerHeartbeatTransport }, { signWorkerHeartbeatRequest }] =
    await Promise.all([clientModule, heartbeatModule]);
  const request = signWorkerHeartbeatRequest({
    workerId: "worker-a", secret: "s".repeat(48), jobId: "job-1", leaseGeneration: 2
  });
  const oversized = createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example",
    maxResponseBytes: 10,
    fetch: async () => response(200, { status: "renewed", leaseExpiresAt: "2026-12-12T21:00:00.000Z", serverNow: "2026-12-12T20:58:00.000Z", leaseGeneration: 2 })
  });
  await assert.rejects(() => oversized.post(request), /exceeded the configured limit/);

  const malformed = createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example",
    fetch: async () => new Response("{", { status: 200, headers: { "content-type": "application/json" } })
  });
  await assert.rejects(() => malformed.post(request), /malformed JSON/);
});

test("worker HTTP transports reject unexpected statuses and non-JSON bodies", async () => {
  const [{ createFetchWorkerHeartbeatTransport }, { signWorkerHeartbeatRequest }] =
    await Promise.all([clientModule, heartbeatModule]);
  const request = signWorkerHeartbeatRequest({
    workerId: "worker-a", secret: "s".repeat(48), jobId: "job-1", leaseGeneration: 2
  });
  const unexpected = createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example",
    fetch: async () => response(401, { status: "error" })
  });
  await assert.rejects(() => unexpected.post(request), /unexpected HTTP response/);
  const nonJson = createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example",
    fetch: async () => new Response("denied", { status: 401, headers: { "content-type": "text/plain" } })
  });
  await assert.rejects(() => nonJson.post(request), /non-JSON response/);
});

test("heartbeat transport rejects non-canonical or invalid lease expiry timestamps", async () => {
  const [{ createFetchWorkerHeartbeatTransport }, { signWorkerHeartbeatRequest }] =
    await Promise.all([clientModule, heartbeatModule]);
  const request = signWorkerHeartbeatRequest({
    workerId: "worker-a", secret: "s".repeat(48), jobId: "job-1", leaseGeneration: 2
  });
  for (const leaseExpiresAt of ["not-a-date", "2026-12-12", "2026-12-12T21:00:00Z", "2026-12-12T21:00:00.000+00:00"]) {
    const transport = createFetchWorkerHeartbeatTransport({
      baseUrl: "https://worker.example",
      fetch: async () => response(200, {
        status: "renewed", leaseExpiresAt, serverNow: "2026-12-12T20:58:00.000Z", leaseGeneration: 2
      })
    });
    await assert.rejects(() => transport.post(request), /unexpected HTTP response/);
  }
});


test("heartbeat transport rejects a missing or non-canonical server clock anchor", async () => {
  const [{ createFetchWorkerHeartbeatTransport }, { signWorkerHeartbeatRequest }] =
    await Promise.all([clientModule, heartbeatModule]);
  const request = signWorkerHeartbeatRequest({
    workerId: "worker-a", secret: "s".repeat(48), jobId: "job-1", leaseGeneration: 2
  });
  for (const serverNow of [undefined, "2026-12-12T20:58:00Z", "not-a-date"]) {
    const payload = {
      status: "renewed",
      leaseExpiresAt: "2026-12-12T21:00:00.000Z",
      ...(serverNow === undefined ? {} : { serverNow }),
      leaseGeneration: 2
    };
    const transport = createFetchWorkerHeartbeatTransport({
      baseUrl: "https://worker.example",
      fetch: async () => response(200, payload)
    });
    await assert.rejects(() => transport.post(request), /unexpected HTTP response/);
  }
});


test("heartbeat transport classifies network and retryable HTTP failures separately from protocol errors", async () => {
  const [{ createFetchWorkerHeartbeatTransport }, { signWorkerHeartbeatRequest }] =
    await Promise.all([clientModule, heartbeatModule]);
  const { WorkerHeartbeatTransportError } = await import("../dist/worker-runtime.js");
  const request = signWorkerHeartbeatRequest({
    workerId: "worker-a", secret: "s".repeat(48), jobId: "job-1", leaseGeneration: 2
  });
  const networkFailure = createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example",
    fetch: async () => { throw new TypeError("network unavailable"); }
  });
  await assert.rejects(() => networkFailure.post(request), WorkerHeartbeatTransportError);

  const serverFailure = createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example",
    fetch: async () => response(503, { status: "unavailable" })
  });
  await assert.rejects(() => serverFailure.post(request), WorkerHeartbeatTransportError);

  const protocolFailure = createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example",
    fetch: async () => response(401, { status: "denied" })
  });
  await assert.rejects(async () => protocolFailure.post(request), error =>
    error instanceof Error &&
    !(error instanceof WorkerHeartbeatTransportError) &&
    /unexpected HTTP response/.test(error.message)
  );
});


test("worker HTTP transports enforce bounded request deadlines and preserve caller cancellation", async () => {
  const [{ createFetchWorkerHeartbeatTransport }, { signWorkerHeartbeatRequest }] =
    await Promise.all([clientModule, heartbeatModule]);
  const request = signWorkerHeartbeatRequest({
    workerId: "worker-a", secret: "s".repeat(48), jobId: "job-1", leaseGeneration: 2
  });
  assert.throws(() => createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example", requestTimeoutMs: 99
  }), /requestTimeoutMs/);
  assert.throws(() => createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example", requestTimeoutMs: 300001
  }), /requestTimeoutMs/);

  let requestSignal;
  const controller = new AbortController();
  const transport = createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example", requestTimeoutMs: 100,
    fetch: async (_url, init) => {
      requestSignal = init.signal;
      return await new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
      });
    }
  });
  const { WorkerHeartbeatTransportError } = await import("../dist/worker-runtime.js");
  // AbortSignal.timeout uses an unref timer; keep this isolated test process alive
  // until the deadline fires, as a real worker host does via its runtime handles.
  const timeoutKeepAlive = setTimeout(() => {}, 250);
  try {
    await assert.rejects(() => transport.post(request, controller.signal), WorkerHeartbeatTransportError);
  } finally {
    clearTimeout(timeoutKeepAlive);
  }
  assert.equal(requestSignal.aborted, true);
  assert.equal(controller.signal.aborted, false);

  const cancelled = new AbortController();
  const cancelTransport = createFetchWorkerHeartbeatTransport({
    baseUrl: "https://worker.example", requestTimeoutMs: 5_000,
    fetch: async (_url, init) => await new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    })
  });
  const pending = cancelTransport.post(request, cancelled.signal);
  cancelled.abort();
  await assert.rejects(pending);
});
