const test = require("node:test");
const assert = require("node:assert/strict");
const { PostgresOrchestrationStore } = require("../dist/postgres-store.js");

const record = {
  deliveryId: "delivery-1",
  receivedAt: "2026-11-29T12:00:00.000Z",
  payloadDigest: "sha256:abc"
};
const job = {
  id: "owner/repo:7:" + "a".repeat(40),
  repository: "owner/repo",
  pullRequestNumber: 7,
  headSha: "a".repeat(40),
  state: "queued",
  installationId: 123,
  repositoryId: 456,
  createdAt: "2026-11-29T12:00:00.000Z",
  updatedAt: "2026-11-29T12:00:00.000Z"
};

function fakePool(handler) {
  const calls = [];
  let released = false;
  return {
    calls,
    get released() { return released; },
    pool: {
      async connect() {
        return {
          async query(sql, values) {
            calls.push({ sql: sql.trim(), values });
            return handler(sql.trim(), values, calls.length);
          },
          release() { released = true; }
        };
      }
    }
  };
}

test("commits delivery and job in one transaction", async () => {
  const fake = fakePool(async (sql) => {
    if (sql === "BEGIN" || sql === "COMMIT") return { rows: [], rowCount: null };
    if (sql.startsWith("INSERT INTO uci_cd_deliveries")) return { rows: [{ delivery_id: record.deliveryId }], rowCount: 1 };
    if (sql.startsWith("INSERT INTO uci_cd_jobs")) return { rows: [{ id: job.id }], rowCount: 1 };
    throw new Error("Unexpected SQL: " + sql);
  });
  const store = new PostgresOrchestrationStore(fake.pool);
  assert.equal(await store.enqueueDeliveryAndJob(record, job), "accepted");
  assert.equal(fake.calls.length, 4);
  assert.equal(fake.calls[0].sql, "BEGIN");
  assert.equal(fake.calls[3].sql, "COMMIT");
  assert.match(fake.calls[1].sql, /ON CONFLICT \(delivery_id\) DO NOTHING/);
  assert.match(fake.calls[2].sql, /ON CONFLICT \(repository, pull_request_number, head_sha\) DO NOTHING/);
  assert.equal(fake.calls[2].values[8], 123);
  assert.equal(fake.calls[2].values[9], 456);
  assert.equal(fake.released, true);
});

test("returns duplicate-delivery only when stored digest matches", async () => {
  const fake = fakePool(async (sql) => {
    if (sql === "BEGIN" || sql === "COMMIT") return { rows: [], rowCount: null };
    if (sql.startsWith("INSERT INTO uci_cd_deliveries")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("SELECT payload_digest")) return { rows: [{ payload_digest: record.payloadDigest }], rowCount: 1 };
    throw new Error("Unexpected SQL: " + sql);
  });
  const store = new PostgresOrchestrationStore(fake.pool);
  assert.equal(await store.enqueueDeliveryAndJob(record, job), "duplicate-delivery");
  assert.equal(fake.calls.some((call) => call.sql.startsWith("INSERT INTO uci_cd_jobs")), false);
  assert.equal(fake.released, true);
});

test("rejects reused delivery ID with a different payload digest and rolls back", async () => {
  const fake = fakePool(async (sql) => {
    if (sql === "BEGIN" || sql === "ROLLBACK") return { rows: [], rowCount: null };
    if (sql.startsWith("INSERT INTO uci_cd_deliveries")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("SELECT payload_digest")) return { rows: [{ payload_digest: "sha256:different" }], rowCount: 1 };
    throw new Error("Unexpected SQL: " + sql);
  });
  const store = new PostgresOrchestrationStore(fake.pool);
  await assert.rejects(
    store.enqueueDeliveryAndJob(record, job),
    /reused with a different payload digest/
  );
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});

test("records a new delivery but does not duplicate an existing PR head job", async () => {
  const fake = fakePool(async (sql) => {
    if (sql === "BEGIN" || sql === "COMMIT") return { rows: [], rowCount: null };
    if (sql.startsWith("INSERT INTO uci_cd_deliveries")) return { rows: [{ delivery_id: record.deliveryId }], rowCount: 1 };
    if (sql.startsWith("INSERT INTO uci_cd_jobs")) return { rows: [], rowCount: 0 };
    if (sql.startsWith("UPDATE uci_cd_jobs")) return { rows: [{ id: job.id }], rowCount: 1 };
    throw new Error("Unexpected SQL: " + sql);
  });
  const store = new PostgresOrchestrationStore(fake.pool);
  assert.equal(await store.enqueueDeliveryAndJob(record, job), "duplicate-job");
  assert.match(fake.calls[3].sql, /installation_id = COALESCE/);
  assert.equal(fake.calls[3].values[0], 123);
  assert.equal(fake.calls[3].values[1], 456);
  assert.equal(fake.calls.at(-1).sql, "COMMIT");
  assert.equal(fake.released, true);
});

test("rolls back when job persistence fails and always releases the client", async () => {
  const fake = fakePool(async (sql) => {
    if (sql === "BEGIN" || sql === "ROLLBACK") return { rows: [], rowCount: null };
    if (sql.startsWith("INSERT INTO uci_cd_deliveries")) return { rows: [{ delivery_id: record.deliveryId }], rowCount: 1 };
    if (sql.startsWith("INSERT INTO uci_cd_jobs")) throw new Error("database unavailable");
    throw new Error("Unexpected SQL: " + sql);
  });
  const store = new PostgresOrchestrationStore(fake.pool);
  await assert.rejects(store.enqueueDeliveryAndJob(record, job), /database unavailable/);
  assert.equal(fake.calls.at(-1).sql, "ROLLBACK");
  assert.equal(fake.released, true);
});
