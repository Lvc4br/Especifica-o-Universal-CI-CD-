const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const hostModule = import("../dist/postgres-sandbox-worker-service.js");

test("stops cleanly before touching PostgreSQL or provisioning a sandbox when shutdown is already requested", async () => {
  const { runPostgresSandboxWorkerService } = await hostModule;
  const { privateKey } = generateKeyPairSync("ed25519");
  const controller = new AbortController();
  controller.abort();
  let connections = 0;
  let starts = 0;
  const result = await runPostgresSandboxWorkerService({
    workerId: "worker-a",
    workerSecret: "s".repeat(48),
    signal: controller.signal,
    pool: { async connect() { connections++; throw new Error("must not connect"); } },
    dispatch: {
      installationId: 11, keyId: "worker-key", privateKey,
      policy: {
        profile: "strict",
        qualityGate: { schemaVersion: "1.0", blockOn: ["error"], failOnInvalidDiagnostics: true }
      },
      allowedCapabilities: ["lint"]
    },
    apiBaseUrl: "https://worker.example",
    resolvePublicKey: async () => undefined,
    sandboxProvider: { async start() { starts++; throw new Error("must not start"); } },
    resources: { timeoutSeconds: 60, memoryLimitMb: 2048, cpuLimit: 1 },
    artifactTransport: { async submit() { throw new Error("must not submit"); } }
  });
  assert.deepEqual(result, { status: "stopped", jobsCompleted: 0, jobsFailed: 0, leasesLost: 0 });
  assert.equal(connections, 0);
  assert.equal(starts, 0);
});
