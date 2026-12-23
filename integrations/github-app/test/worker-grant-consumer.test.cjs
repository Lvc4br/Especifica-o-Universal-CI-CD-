const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash, generateKeyPairSync } = require("node:crypto");
const grantModule = import("../dist/execution-grant.js");
const consumerModule = import("../dist/worker-grant-consumer.js");

async function fixture(overrides = {}) {
  const { issueExecutionGrant, executionPolicyDigest } = await grantModule;
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const policy = { profile: "strict" };
  const policySha256 = executionPolicyDigest(policy);
  const job = {
    id: "owner/repo:12:" + "b".repeat(40),
    repository: "owner/repo",
    pullRequestNumber: 12,
    headSha: "b".repeat(40),
    state: "running",
    createdAt: "2026-12-12T20:00:00.000Z",
    updatedAt: "2026-12-12T20:00:00.000Z",
    leaseOwner: "worker-1",
    leaseExpiresAt: "2026-12-12T20:05:00.000Z",
    leaseGeneration: 4,
    attemptCount: 1
  };
  const token = issueExecutionGrant({
    workerId: "worker-1",
    jobId: job.id,
    repository: job.repository,
    pullRequestNumber: job.pullRequestNumber,
    headSha: job.headSha,
    leaseGeneration: job.leaseGeneration,
    keyId: "test-key",
    privateKey,
    policySha256,
    allowedCapabilities: ["lint"],
    ttlSeconds: 120,
    now: () => Date.parse("2026-12-12T20:00:00.000Z")
  });
  const claims = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
  const tokenSha256 = createHash("sha256").update(token).digest("hex");
  let consumed = 0;
  const persistence = {
    async getActiveLeaseWindow() {
      return {
        databaseNow: "2026-12-12T20:00:30.000Z",
        leaseExpiresAt: job.leaseExpiresAt
      };
    },
    async getGrant(grantId) {
      if (grantId !== claims.grantId) return undefined;
      return {
        grantId: claims.grantId,
        tokenSha256,
        workerId: claims.workerId,
        jobId: claims.jobId,
        repository: claims.repository,
        pullRequestNumber: claims.pullRequestNumber,
        headSha: claims.headSha,
        leaseGeneration: claims.leaseGeneration,
        keyId: claims.keyId,
        policySha256: claims.policySha256,
        allowedCapabilities: claims.allowedCapabilities,
        issuedAt: claims.issuedAt,
        expiresAt: claims.expiresAt
      };
    },
    async consumeGrant(input) {
      consumed += 1;
      assert.equal(input.grantId, claims.grantId);
      return "consumed";
    },
    async persistIfLeaseActive() { throw new Error("not used"); },
    async revokeGrant() { return false; }
  };
  const dispatched = {
    job,
    grantToken: token,
    grant: claims
  };
  return {
    options: { persistence, resolvePublicKey: async keyId => keyId === "test-key" ? publicKey : undefined,
      now: () => Date.parse("2026-12-12T20:00:30.000Z") },
    dispatched: { ...dispatched, ...overrides },
    get consumed() { return consumed; }
  };
}

test("consumes and binds the durable signed grant to the exact dispatched lease", async () => {
  const { createDurableWorkerGrantConsumer } = await consumerModule;
  const h = await fixture();
  const consume = createDurableWorkerGrantConsumer(h.options);
  assert.equal(await consume(h.dispatched), true);
  assert.equal(h.consumed, 1);
});

test("rejects a dispatched job whose lease generation differs from verified grant", async () => {
  const { createDurableWorkerGrantConsumer } = await consumerModule;
  const h = await fixture();
  h.dispatched.job = { ...h.dispatched.job, leaseGeneration: 5 };
  const consume = createDurableWorkerGrantConsumer(h.options);
  assert.equal(await consume(h.dispatched), false);
  assert.equal(h.consumed, 1);
});

test("rejects malformed dispatched grant without touching persistence", async () => {
  const { createDurableWorkerGrantConsumer } = await consumerModule;
  const h = await fixture({ grantToken: "not-a-token" });
  const consume = createDurableWorkerGrantConsumer(h.options);
  assert.equal(await consume(h.dispatched), false);
  assert.equal(h.consumed, 0);
});
