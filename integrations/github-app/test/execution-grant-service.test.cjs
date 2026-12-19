const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync, createHash } = require("node:crypto");
const servicePromise = import("../dist/execution-grant-service.js");

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const now = Date.parse("2026-12-08T12:00:00.000Z");
const binding = {
  workerId: "worker-west-2",
  jobId: "owner/repo:9:" + "a".repeat(40),
  repository: "owner/repo",
  pullRequestNumber: 9,
  headSha: "a".repeat(40),
  leaseGeneration: 4
};
const issueInput = {
  ...binding,
  keyId: "control-plane-2026-01",
  privateKey,
  policy: { capabilities: ["lint", "test"], timeoutSeconds: 600 },
  allowedCapabilities: ["lint", "test"],
  ttlSeconds: 300,
  now: () => Date.parse("1999-01-01T00:00:00.000Z")
};

class MemoryGrantPersistence {
  constructor() {
    this.record = undefined;
    this.activeLease = true;
    this.databaseNow = new Date(now).toISOString();
    this.leaseExpiresAt = new Date(now + 180_000).toISOString();
    this.revoked = false;
    this.consumed = false;
  }
  async getActiveLeaseWindow() {
    if (!this.activeLease) return undefined;
    return { databaseNow: this.databaseNow, leaseExpiresAt: this.leaseExpiresAt };
  }
  async persistIfLeaseActive(record) {
    if (!this.activeLease || this.record) return false;
    this.record = structuredClone(record);
    return true;
  }
  async getGrant(grantId) {
    if (!this.record || this.record.grantId !== grantId ||
        this.revoked || this.consumed) return undefined;
    return structuredClone(this.record);
  }
  async revokeGrant(grantId, workerId) {
    if (!this.record || this.record.grantId !== grantId ||
        this.record.workerId !== workerId || this.revoked || this.consumed) return false;
    this.revoked = true;
    return true;
  }
  async consumeGrant(input) {
    if (!this.record || this.record.grantId !== input.grantId ||
        this.record.tokenSha256 !== input.tokenSha256) return "invalid";
    if (this.revoked) return "revoked";
    if (this.consumed) return "already-consumed";
    if (!this.activeLease) return "stale";
    this.consumed = true;
    return "consumed";
  }
}

function options(persistence) {
  return {
    persistence,
    resolvePublicKey: async keyId => keyId === "control-plane-2026-01" ? publicKey : undefined,
    now: () => Date.parse("1999-01-01T00:00:00.000Z")
  };
}

test("issues and persists a grant only for an active fenced lease", async () => {
  const { issueDurableExecutionGrant } = await servicePromise;
  const persistence = new MemoryGrantPersistence();
  const issued = await issueDurableExecutionGrant(issueInput, options(persistence));
  assert.ok(issued);
  assert.equal(issued.claims.workerId, binding.workerId);
  assert.equal(issued.claims.leaseGeneration, binding.leaseGeneration);
  assert.equal(issued.claims.issuedAt, new Date(now).toISOString());
  assert.equal(issued.claims.expiresAt, new Date(now + 180_000).toISOString());
  assert.equal(persistence.record.grantId, issued.claims.grantId);
  assert.equal(persistence.record.tokenSha256,
    createHash("sha256").update(issued.token).digest("hex"));
  assert.equal(JSON.stringify(persistence.record).includes(issued.token), false);
});

test("does not return a token when the lease is stale during atomic persistence", async () => {
  const { issueDurableExecutionGrant } = await servicePromise;
  const persistence = new MemoryGrantPersistence();
  persistence.activeLease = false;
  assert.equal(await issueDurableExecutionGrant(issueInput, options(persistence)), undefined);
  assert.equal(persistence.record, undefined);
});

test("consumes a registered grant once and rejects subsequent consumption", async () => {
  const { issueDurableExecutionGrant, consumeDurableExecutionGrant } = await servicePromise;
  const persistence = new MemoryGrantPersistence();
  const issued = await issueDurableExecutionGrant(issueInput, options(persistence));
  const first = await consumeDurableExecutionGrant(issued.token, options(persistence));
  assert.equal(first.accepted, true);
  assert.equal(first.claims.grantId, issued.claims.grantId);
  const second = await consumeDurableExecutionGrant(issued.token, options(persistence));
  assert.equal(second.accepted, false);
  assert.equal(second.reason, "grant is not registered");
});

test("rejects a grant after lease loss or explicit revocation", async () => {
  const { issueDurableExecutionGrant, consumeDurableExecutionGrant, revokeDurableExecutionGrant } = await servicePromise;
  const stalePersistence = new MemoryGrantPersistence();
  const staleGrant = await issueDurableExecutionGrant(issueInput, options(stalePersistence));
  stalePersistence.activeLease = false;
  const stale = await consumeDurableExecutionGrant(staleGrant.token, options(stalePersistence));
  assert.equal(stale.accepted, false);
  assert.equal(stale.reason, "stale");

  const revokedPersistence = new MemoryGrantPersistence();
  const revokedGrant = await issueDurableExecutionGrant(issueInput, options(revokedPersistence));
  assert.equal(await revokeDurableExecutionGrant(revokedGrant.claims.grantId,
    revokedPersistence, binding.workerId), true);
  const revoked = await consumeDurableExecutionGrant(revokedGrant.token, options(revokedPersistence));
  assert.equal(revoked.accepted, false);
  assert.equal(revoked.reason, "grant is not registered");
});

test("does not consume a token whose registered digest differs", async () => {
  const { issueDurableExecutionGrant, consumeDurableExecutionGrant } = await servicePromise;
  const persistence = new MemoryGrantPersistence();
  const issued = await issueDurableExecutionGrant(issueInput, options(persistence));
  persistence.record.tokenSha256 = "f".repeat(64);
  const result = await consumeDurableExecutionGrant(issued.token, options(persistence));
  assert.equal(result.accepted, false);
  assert.equal(result.reason, "grant token does not match the registered token");
  assert.equal(persistence.consumed, false);
});


test("caps a durable grant at the database lease window and refuses insufficient headroom", async () => {
  const { issueDurableExecutionGrant } = await servicePromise;
  const persistence = new MemoryGrantPersistence();
  persistence.leaseExpiresAt = new Date(now + 20_000).toISOString();
  const tooShort = await issueDurableExecutionGrant(issueInput, options(persistence));
  assert.equal(tooShort, undefined);
  assert.equal(persistence.record, undefined);

  persistence.leaseExpiresAt = new Date(now + 45_000).toISOString();
  const bounded = await issueDurableExecutionGrant(issueInput, options(persistence));
  assert.ok(bounded);
  assert.equal(bounded.claims.expiresAt, persistence.leaseExpiresAt);
});
