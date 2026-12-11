const test = require("node:test");
const assert = require("node:assert/strict");
const { generateKeyPairSync } = require("node:crypto");
const grantPromise = import("../dist/execution-grant.js");

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const now = Date.parse("2026-12-07T19:00:00.000Z");
const expected = {
  workerId: "worker-east-1",
  jobId: "owner/repo:42:" + "a".repeat(40),
  repository: "owner/repo",
  pullRequestNumber: 42,
  headSha: "a".repeat(40),
  leaseGeneration: 7,
  policySha256: "b".repeat(64),
  allowedCapabilities: ["lint", "test", "security"]
};
const common = {
  ...expected,
  keyId: "control-plane-2026-01",
  privateKey,
  policySha256: "b".repeat(64),
  allowedCapabilities: ["lint", "test", "security"],
  now: () => now,
  grantId: "c".repeat(32)
};

async function issue() {
  const { issueExecutionGrant } = await grantPromise;
  return issueExecutionGrant(common);
}

function verifier(overrides = {}) {
  return {
    expected,
    now: () => now,
    resolvePublicKey: async keyId => keyId === "control-plane-2026-01" ? publicKey : undefined,
    ...overrides
  };
}

test("issues and verifies a short-lived Ed25519 grant bound to exact lease identity", async () => {
  const { verifyExecutionGrant } = await grantPromise;
  const token = await issue();
  const result = await verifyExecutionGrant(token, verifier());
  assert.equal(result.valid, true);
  assert.equal(result.claims.workerId, expected.workerId);
  assert.equal(result.claims.jobId, expected.jobId);
  assert.equal(result.claims.leaseGeneration, expected.leaseGeneration);
  assert.deepEqual(result.claims.allowedCapabilities, ["lint", "security", "test"]);
  assert.equal(result.claims.expiresAt, new Date(now + 300_000).toISOString());
});

test("rejects tampering and a grant signed by an unknown key", async () => {
  const { verifyExecutionGrant } = await grantPromise;
  const token = await issue();
  const [payload, signature] = token.split(".");
  const changed = Buffer.from(payload, "base64url");
  changed[changed.length - 2] ^= 1;
  const tampered = changed.toString("base64url") + "." + signature;
  assert.equal((await verifyExecutionGrant(tampered, verifier())).valid, false);
  assert.equal((await verifyExecutionGrant(token, verifier({
    resolvePublicKey: async () => undefined
  }))).valid, false);
});

test("rejects stale lease generations and mismatched PR head", async () => {
  const { verifyExecutionGrant } = await grantPromise;
  const token = await issue();
  const stale = await verifyExecutionGrant(token, verifier({
    expected: { ...expected, leaseGeneration: expected.leaseGeneration + 1 }
  }));
  assert.equal(stale.valid, false);
  const moved = await verifyExecutionGrant(token, verifier({
    expected: { ...expected, headSha: "d".repeat(40) }
  }));
  assert.equal(moved.valid, false);
});

test("rejects expired, future-dated and overlong grants", async () => {
  const { issueExecutionGrant, verifyExecutionGrant } = await grantPromise;
  const expiredToken = issueExecutionGrant({ ...common, now: () => now - 400_000, ttlSeconds: 300 });
  assert.equal((await verifyExecutionGrant(expiredToken, verifier())).valid, false);
  const futureToken = issueExecutionGrant({ ...common, now: () => now + 120_000 });
  assert.equal((await verifyExecutionGrant(futureToken, verifier())).valid, false);
  assert.throws(() => issueExecutionGrant({ ...common, ttlSeconds: 3601 }), /between 30 and 3600/);
});

test("rejects delivery, arbitrary commands, duplicate capabilities and malformed bindings", async () => {
  const { issueExecutionGrant } = await grantPromise;
  assert.throws(() => issueExecutionGrant({ ...common, allowedCapabilities: ["delivery"] }), /unsupported/);
  assert.throws(() => issueExecutionGrant({ ...common, allowedCapabilities: ["test", "test"] }), /unsupported or duplicate/);
  assert.throws(() => issueExecutionGrant({ ...common, headSha: "not-a-sha" }), /binding is malformed/);
  assert.throws(() => issueExecutionGrant({ ...common, repository: "owner/../repo" }), /binding is malformed/);
});

test("requires an Ed25519 private signing key and computes bounded policy digests", async () => {
  const { executionPolicyDigest, issueExecutionGrant } = await grantPromise;
  const { privateKey: rsaKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  assert.throws(() => issueExecutionGrant({ ...common, privateKey: rsaKey }), /Ed25519 private key/);
  assert.match(executionPolicyDigest({ b: 2, a: 1 }), /^[a-f0-9]{64}$/);
  assert.throws(() => executionPolicyDigest("x".repeat(1024 * 1024 + 1)), /at most 1 MiB/);
});


test("rejects grants whose policy digest or capability set differs from the approved plan", async () => {
  const { verifyExecutionGrant } = await grantPromise;
  const token = await issue();
  const changedPolicy = await verifyExecutionGrant(token, verifier({
    expected: { ...expected, policySha256: "d".repeat(64) }
  }));
  assert.equal(changedPolicy.valid, false);
  const expanded = await verifyExecutionGrant(token, verifier({
    expected: { ...expected, allowedCapabilities: ["lint", "test"] }
  }));
  assert.equal(expanded.valid, false);
});


test("fails closed for malformed verifier options and clock failures", async () => {
  const { verifyExecutionGrant } = await grantPromise;
  const token = await issue();
  assert.equal((await verifyExecutionGrant(token, undefined)).valid, false);
  assert.equal((await verifyExecutionGrant(token, {})).valid, false);
  assert.equal((await verifyExecutionGrant(token, verifier({
    resolvePublicKey: undefined
  }))).valid, false);
  assert.equal((await verifyExecutionGrant(token, verifier({
    now: () => { throw new Error("clock unavailable"); }
  }))).valid, false);
  assert.equal((await verifyExecutionGrant(token, verifier({
    maxFutureClockSkewSeconds: 301
  }))).valid, false);
});


test("computes policy digests from canonical JSON independent of object key order", async () => {
  const { executionPolicyDigest } = await grantPromise;
  assert.equal(
    executionPolicyDigest({ z: 1, nested: { b: true, a: [1, 2] } }),
    executionPolicyDigest({ nested: { a: [1, 2], b: true }, z: 1 })
  );
  assert.notEqual(
    executionPolicyDigest({ capabilities: ["lint", "test"] }),
    executionPolicyDigest({ capabilities: ["test", "lint"] })
  );
  assert.throws(() => executionPolicyDigest({ value: undefined }), /JSON-compatible/);
  assert.throws(() => executionPolicyDigest({ value: Number.NaN }), /finite JSON numbers/);
  const circular = {};
  circular.self = circular;
  assert.throws(() => executionPolicyDigest(circular), /circular references/);
});
