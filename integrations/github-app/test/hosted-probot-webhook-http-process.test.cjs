const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { generateKeyPairSync, createHash } = require("node:crypto");

function webhookEnv() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    DATABASE_URL: "postgresql://user:password@db.example.test/uci?sslmode=verify-full",
    GITHUB_APP_ID: "123",
    GITHUB_APP_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString().trim(),
    GITHUB_WEBHOOK_SECRET: "w".repeat(32)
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
              version: m.version, name: m.name,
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

test("composed webhook process closes HTTP listener before PostgreSQL pool and removes signal handlers", async () => {
  const { runHostedProbotWebhookHttpProcess } = await import("../dist/hosted-probot-webhook-http-process.js");
  const { FakePool, ended } = fakePoolClass();
  const source = new EventEmitter();
  const events = [];
  let address;
  let announce;
  const listening = new Promise(resolve => { announce = resolve; });
  const app = {
    on(event) { events.push(event); },
    async getNodeMiddleware() {
      return (_request, response) => { response.writeHead(202); response.end("accepted"); };
    }
  };

  const running = runHostedProbotWebhookHttpProcess({
    env: webhookEnv(), Pool: FakePool, app, source, host: "127.0.0.1", port: 0,
    onListening(value) { address = value; announce(value); }
  });

  await listening;
  const base = `http://127.0.0.1:${address.port}`;
  const ready = await fetch(`${base}/readyz`);
  assert.equal(ready.status, 200);
  const webhook = await fetch(`${base}/api/github/webhooks`);
  assert.equal(webhook.status, 202);
  assert.equal(ended(), 0);

  source.emit("SIGTERM");
  const result = await running;
  assert.deepEqual(result, address);
  assert.equal(ended(), 1);
  assert.equal(source.listenerCount("SIGINT"), 0);
  assert.equal(source.listenerCount("SIGTERM"), 0);
  assert.ok(events.includes("pull_request.opened"));
  assert.ok(events.includes("installation.created"));
});

test("composed webhook process closes the database pool when HTTP startup fails", async () => {
  const { runHostedProbotWebhookHttpProcess } = await import("../dist/hosted-probot-webhook-http-process.js");
  const { FakePool, ended } = fakePoolClass();
  await assert.rejects(runHostedProbotWebhookHttpProcess({
    env: webhookEnv(), Pool: FakePool,
    app: { on() {}, async getNodeMiddleware() { return () => true; } },
    host: "invalid host name", port: 0
  }));
  assert.equal(ended(), 1);
});
