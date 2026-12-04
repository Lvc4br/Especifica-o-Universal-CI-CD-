const test = require("node:test");
const assert = require("node:assert/strict");
const { WorkspaceSnapshotRegistry } = require("../out/workspaceSnapshotRegistry.js");

const binding = {
  workspaceIdentityDigest: "a".repeat(64),
  adapterId: "node-test",
  adapterVersion: "1.2.3",
  catalogDigest: "b".repeat(64)
};
const requestDigest = "c".repeat(64);
const snapshotId = "123e4567-e89b-42d3-a456-426614174000";

function fakeSnapshot(id = snapshotId) {
  let verifyCount = 0;
  let cleanupCount = 0;
  const manifest = {
    protocolVersion: "1", snapshotId: id,
    files: [{ path: "package.json", size: 2, sha256: "d".repeat(64) }],
    totalBytes: 2, digest: "e".repeat(64)
  };
  return {
    directory: "/tmp/uci-registry-test-" + id,
    manifest,
    async verify() { verifyCount += 1; },
    async cleanup() { cleanupCount += 1; },
    counts() { return { verifyCount, cleanupCount }; }
  };
}

test("binds a prepared snapshot to one request/grant and permits one lease", async () => {
  const registry = new WorkspaceSnapshotRegistry();
  const snapshot = fakeSnapshot();
  const reference = await registry.register(snapshot, binding);
  assert.deepEqual(reference, {
    protocolVersion: "1", snapshotId,
    manifestDigest: "e".repeat(64), fileCount: 1, totalBytes: 2
  });
  registry.approve(snapshotId, requestDigest, "grant-1");
  const lease = await registry.acquire(snapshotId, requestDigest, "grant-1", binding);
  await lease.verify();
  await lease.finish();
  await lease.finish();
  assert.equal(snapshot.counts().cleanupCount, 1);
  assert.equal(registry.size, 0);
  await assert.rejects(() => registry.acquire(snapshotId, requestDigest, "grant-1", binding), /not in approved state/);
});

test("a mismatched request or grant burns and cleans the snapshot", async () => {
  const registry = new WorkspaceSnapshotRegistry();
  const snapshot = fakeSnapshot();
  await registry.register(snapshot, binding);
  registry.approve(snapshotId, requestDigest, "grant-1");
  await assert.rejects(() => registry.acquire(snapshotId, "f".repeat(64), "grant-1", binding), /does not match/);
  assert.equal(snapshot.counts().cleanupCount, 1);
  assert.equal(registry.size, 0);
});

test("concurrent acquisition cannot create a second lease", async () => {
  const registry = new WorkspaceSnapshotRegistry();
  const snapshot = fakeSnapshot();
  await registry.register(snapshot, binding);
  registry.approve(snapshotId, requestDigest, "grant-1");
  const first = registry.acquire(snapshotId, requestDigest, "grant-1", binding);
  await assert.rejects(() => registry.acquire(snapshotId, requestDigest, "grant-1", binding), /not in approved state/);
  const lease = await first;
  await lease.fail();
  assert.equal(snapshot.counts().cleanupCount, 1);
});

test("expires prepared and approved snapshots and cleans them", async () => {
  let now = 1000;
  const registry = new WorkspaceSnapshotRegistry({ now: () => now, preparedTtlMs: 1000 });
  const prepared = fakeSnapshot(snapshotId);
  const approved = fakeSnapshot("123e4567-e89b-42d3-a456-426614174001");
  await registry.register(prepared, binding);
  await registry.register(approved, binding);
  registry.approve(approved.manifest.snapshotId, requestDigest, "grant-2");
  now = 2000;
  assert.equal(await registry.cleanupExpired(), 2);
  assert.equal(prepared.counts().cleanupCount, 1);
  assert.equal(approved.counts().cleanupCount, 1);
  assert.equal(registry.size, 0);
});

test("rejects duplicate IDs, invalid bindings, and registry capacity overflow", async () => {
  const registry = new WorkspaceSnapshotRegistry({ maxEntries: 1 });
  await registry.register(fakeSnapshot(), binding);
  await assert.rejects(() => registry.register(fakeSnapshot(), binding), /already exists/);
  const other = fakeSnapshot("123e4567-e89b-42d3-a456-426614174001");
  await assert.rejects(() => registry.register(other, binding), /capacity/);
  await assert.rejects(() => registry.register(fakeSnapshot("123e4567-e89b-42d3-a456-426614174002"), {
    ...binding, catalogDigest: "invalid"
  }), /binding is invalid/);
});

test("retains failed cleanup entries so a later host sweep can retry", async () => {
  const registry = new WorkspaceSnapshotRegistry();
  const snapshot = fakeSnapshot();
  let attempts = 0;
  const originalCleanup = snapshot.cleanup;
  snapshot.cleanup = async () => {
    attempts += 1;
    if (attempts === 1) throw new Error("simulated filesystem cleanup failure");
    await originalCleanup();
  };
  await registry.register(snapshot, binding);
  const first = await registry.cleanupAll();
  assert.deepEqual(first, { cleaned: 0, failed: 1 });
  assert.equal(registry.size, 1);
  const second = await registry.cleanupAll();
  assert.deepEqual(second, { cleaned: 1, failed: 0 });
  assert.equal(registry.size, 0);
  assert.equal(attempts, 2);
});
