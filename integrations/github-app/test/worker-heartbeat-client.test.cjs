const test = require("node:test");
const assert = require("node:assert/strict");
const { verifyWorkerRequest } = require("../dist/worker-authentication.js");
const { signWorkerHeartbeatRequest } = require("../dist/worker-heartbeat-client.js");
const { WORKER_HEARTBEAT_PATH } = require("../dist/worker-heartbeat.js");

const secret = "heartbeat-client-test-secret".padEnd(40, "x");
const now = Date.parse("2026-12-09T12:00:00.000Z");

test("heartbeat signer produces exact server-verifiable request bytes", async () => {
  const signed = signWorkerHeartbeatRequest({
    workerId: "worker-1", secret, jobId: "job-42", leaseGeneration: 7,
    now: () => now, nonce: "a".repeat(48)
  });
  assert.equal(signed.path, WORKER_HEARTBEAT_PATH);
  assert.deepEqual(JSON.parse(signed.rawBody.toString("utf8")), {
    jobId: "job-42", leaseGeneration: 7
  });
  const verified = await verifyWorkerRequest({
    workerId: signed.headers["x-uci-worker-id"],
    method: signed.method, path: signed.path,
    timestamp: signed.timestamp, nonce: signed.nonce,
    signature: signed.signature, rawBody: signed.rawBody
  }, {
    credentials: { getActiveSecret: async id => id === "worker-1" ? secret : undefined },
    now: () => now
  });
  assert.equal(verified.workerId, "worker-1");
  assert.equal(verified.nonce, "a".repeat(48));
});

test("heartbeat signer rejects invalid binding and weak credentials", () => {
  assert.throws(() => signWorkerHeartbeatRequest({
    workerId: "worker-1", secret, jobId: "job-1", leaseGeneration: 0
  }), /leaseGeneration/);
  assert.throws(() => signWorkerHeartbeatRequest({
    workerId: "worker-1", secret: "weak", jobId: "job-1", leaseGeneration: 1
  }), /at least 32/);
  assert.throws(() => signWorkerHeartbeatRequest({
    workerId: "worker-1", secret, jobId: "job-1", leaseGeneration: 1, nonce: "bad"
  }), /nonce/);
});
