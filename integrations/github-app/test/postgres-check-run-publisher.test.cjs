const test = require("node:test");
const assert = require("node:assert/strict");
const factoryModule = import("../dist/postgres-check-run-publisher.js");
const publisherModule = import("../dist/check-run-publisher.js");

test("composes the PostgreSQL store and durable authorizer with injected Checks transport", async () => {
  const { createPostgresCheckRunPublisher } = await factoryModule;
  const { CheckRunPublisher } = await publisherModule;
  const pool = { async connect() { throw new Error("not called by constructor"); } };
  const transport = {
    async findByExternalId() {},
    async create() {},
    async getById() {},
    async update() {}
  };
  const publisher = createPostgresCheckRunPublisher({ pool, transport });
  assert.ok(publisher instanceof CheckRunPublisher);
});

test("rejects incomplete transport instead of constructing a partially working publisher", async () => {
  const { createPostgresCheckRunPublisher } = await factoryModule;
  assert.throws(() => createPostgresCheckRunPublisher({
    pool: { async connect() {} },
    transport: { async create() {} }
  }), /complete GitHub Checks transport/);
});
