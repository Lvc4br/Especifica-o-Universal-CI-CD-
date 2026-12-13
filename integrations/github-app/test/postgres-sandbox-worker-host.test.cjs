const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const { runPostgresSandboxWorkerHost } = require("../dist/postgres-sandbox-worker-host.js");

function fixture(overrides = {}) {
  const pair = generateKeyPairSync("ed25519");
  const pool = { async connect() { throw new Error("pre-aborted host must not access PostgreSQL"); } };
  const controller = new AbortController();
  controller.abort(new Error("test shutdown"));
  const app = { async auth() { throw new Error("pre-aborted outbox must not mint a token"); } };
  return {
    pool,
    signal: controller.signal,
    worker: {
      workerId: "worker-host-test",
      workerSecret: "w".repeat(48),
      dispatch: {
        installationId: 42,
        keyId: "worker-key-1",
        privateKey: pair.privateKey,
        policy: {
          profile: "strict",
          qualityGate: { schemaVersion: "1.0", blockOn: ["error"], failOnInvalidDiagnostics: true }
        },
        allowedCapabilities: ["lint"]
      },
      apiBaseUrl: "https://worker.example.test",
      resolvePublicKey: async () => pair.publicKey,
      sandboxProvider: { async start() { throw new Error("must not start"); } },
      resources: { cpuLimit: 1, memoryLimitMb: 2048, timeoutSeconds: 30 },
      artifactTransport: { async submit() { throw new Error("must not submit"); } }
    },
    outbox: { app, installationId: 42 },
    ...overrides
  };
}

test("supervises both installation-scoped loops and returns after shared shutdown", async () => {
  const result = await runPostgresSandboxWorkerHost(fixture());
  assert.deepEqual(result.worker, {
    status: "stopped", jobsCompleted: 0, jobsFailed: 0, leasesLost: 0
  });
  assert.deepEqual(result.outbox, {
    batches: 0, claimed: 0, delivered: 0, retried: 0, stale: 0, errors: 0
  });
});

test("rejects mismatched GitHub App installation identities before starting loops", async () => {
  const options = fixture();
  options.outbox.installationId = 99;
  await assert.rejects(() => runPostgresSandboxWorkerHost(options), /same GitHub App installation/);
});

test("requires one shared PostgreSQL pool and an AbortSignal", async () => {
  const options = fixture();
  await assert.rejects(() => runPostgresSandboxWorkerHost({ ...options, pool: undefined }), /shared PostgreSQL pool/);
  await assert.rejects(() => runPostgresSandboxWorkerHost({ ...options, signal: undefined }), /AbortSignal/);
});

test("aborts the peer loop when worker composition fails and propagates the startup error", async () => {
  const options = fixture();
  const controller = new AbortController();
  options.signal = controller.signal;
  options.worker.dispatch.policy = { profile: "strict" };
  let databaseAttempts = 0;
  let outboxErrors = 0;
  options.pool.connect = async () => {
    databaseAttempts += 1;
    throw new Error("outbox database unavailable");
  };
  options.outbox.onError = () => { outboxErrors += 1; };

  await assert.rejects(
    () => runPostgresSandboxWorkerHost(options),
    error => error instanceof AggregateError && /worker host failed/.test(error.message)
  );
  assert.equal(controller.signal.aborted, false, "internal failure must not mutate the caller's signal");
  assert.equal(databaseAttempts, 1);
  assert.equal(outboxErrors, 1);
});
