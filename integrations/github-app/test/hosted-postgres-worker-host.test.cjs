const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, createHash } = require("node:crypto");

function workerEnv() {
  const { publicKey } = generateKeyPairSync("ed25519");
  return {
    DATABASE_URL: "postgresql://user:password@db.example.test/uci?sslmode=verify-full",
    UCI_INSTALLATION_ID: "42",
    UCI_WORKER_ID: "worker-hosted-test",
    UCI_API_BASE_URL: "https://worker.example.test",
    UCI_WORKER_HMAC_SECRET: "h".repeat(48),
    UCI_GRANT_PUBLIC_KEYS: JSON.stringify({
      "grant-key-1": publicKey.export({ type: "spki", format: "pem" }).toString().trim()
    }),
    UCI_RUNNER_IMAGE: "ghcr.io/example/uci-runner@sha256:" + "a".repeat(64)
  };
}

function fakePoolClass() {
  let ended = 0;
  class FakePool {
    async query() { return { rows: [{ value: 1 }], rowCount: 1 }; }
    async connect() {
      return {
        async query(sql) {
          if (sql.startsWith("SELECT version, name, checksum")) {
            const { loadPostgresMigrations } = await import("../dist/postgres-migration-loader.js");
            const migrations = await loadPostgresMigrations();
            return { rows: migrations.map(m => ({
              version: m.version,
              name: m.name,
              checksum: createHash("sha256").update(m.sql, "utf8").digest("hex")
            })), rowCount: migrations.length };
          }
          return { rows: [], rowCount: 0 };
        },
        release() {}
      };
    }
    async end() { ended += 1; }
  }
  return { FakePool, ended: () => ended };
}

test("hosted worker rejects an injected worker identity that differs from deployment config", async () => {
  const { runHostedPostgresSandboxWorkerHost } = await import("../dist/hosted-postgres-worker-host.js");
  const { FakePool, ended } = fakePoolClass();
  const env = workerEnv();
  await assert.rejects(runHostedPostgresSandboxWorkerHost({
    env,
    Pool: FakePool,
    app: { async auth() { throw new Error("outbox must not start after identity rejection"); } },
    signal: new AbortController().signal,
    worker: {
      workerId: "different-worker",
      workerSecret: env.UCI_WORKER_HMAC_SECRET,
      apiBaseUrl: env.UCI_API_BASE_URL,
      dispatch: { installationId: 42 }
    }
  }), /does not match hosted configuration/);
  assert.equal(ended(), 1, "the hosted pool must close after role validation fails");
});
