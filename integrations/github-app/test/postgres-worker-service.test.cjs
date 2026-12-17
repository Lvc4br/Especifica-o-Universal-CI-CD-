const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const hostModule = import("../dist/postgres-worker-service.js");

function fixture(overrides = {}) {
  const { privateKey } = generateKeyPairSync("ed25519");
  const controller = new AbortController();
  controller.abort();
  let connections = 0;
  return {
    options: {
      workerId: "worker-a",
      workerSecret: "s".repeat(48),
      signal: controller.signal,
      execute: async () => { throw new Error("must not execute"); },
      finalize: async () => { throw new Error("must not finalize"); },
      pool: { async connect() { connections += 1; throw new Error("database must not be touched"); } },
      dispatch: {
        installationId: 11,
        keyId: "worker-signing-key",
        privateKey,
        policy: { profile: "strict" },
        allowedCapabilities: ["lint"]
      },
      apiBaseUrl: "https://worker.example",
      resolvePublicKey: async () => undefined,
      ...overrides
    },
    get connections() { return connections; }
  };
}

test("composes PostgreSQL dispatcher, durable grant consumer and heartbeat transport", async () => {
  const { runPostgresWorkerService } = await hostModule;
  const h = fixture();
  const result = await runPostgresWorkerService(h.options);
  assert.deepEqual(result, {
    status: "stopped",
    jobsCompleted: 0,
    jobsFailed: 0,
    leasesLost: 0
  });
  assert.equal(h.connections, 0);
});

test("rejects an insecure worker API origin before entering the worker loop", async () => {
  const { runPostgresWorkerService } = await hostModule;
  const h = fixture({ apiBaseUrl: "http://worker.example" });
  await assert.rejects(() => runPostgresWorkerService(h.options), /HTTPS origin/);
  assert.equal(h.connections, 0);
});

test("rejects invalid PostgreSQL and grant-key configuration", async () => {
  const { runPostgresWorkerService } = await hostModule;
  const h = fixture({ pool: {} });
  await assert.rejects(() => runPostgresWorkerService(h.options), /PostgreSQL pool is required/);

  const { privateKey: rsaPrivateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const invalidKey = fixture({
    dispatch: {
      installationId: 11,
      keyId: "worker-signing-key",
      privateKey: rsaPrivateKey,
      policy: { profile: "strict" },
      allowedCapabilities: ["lint"]
    }
  });
  await assert.rejects(() => runPostgresWorkerService(invalidKey.options), /Ed25519 private key/);
});
