const test = require("node:test");
const assert = require("node:assert/strict");
const providerModule = import("../dist/installation-token-provider.js");

test("caches a token per installation until the refresh window", async () => {
  const { InstallationTokenProvider } = await providerModule;
  let now = 1_000_000;
  let mints = 0;
  const provider = new InstallationTokenProvider(async () => {
    mints += 1;
    return { token: `token-${mints}`, expiresAt: new Date(now + 300_000).toISOString() };
  }, { now: () => now, refreshSkewMs: 60_000 });

  assert.equal(await provider.getToken(12), "token-1");
  assert.equal(await provider.getToken(12), "token-1");
  assert.equal(await provider.getToken(13), "token-2");
  assert.equal(mints, 2);

  now += 250_000;
  assert.equal(await provider.getToken(12), "token-3");
  assert.equal(mints, 3);
});

test("deduplicates concurrent token minting for the same installation", async () => {
  const { InstallationTokenProvider } = await providerModule;
  let mints = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const provider = new InstallationTokenProvider(async () => {
    mints += 1;
    await gate;
    return { token: "shared-token", expiresAt: new Date(Date.now() + 300_000).toISOString() };
  });

  const first = provider.getToken(42);
  const second = provider.getToken(42);
  await Promise.resolve();
  assert.equal(mints, 1);
  release();
  assert.deepEqual(await Promise.all([first, second]), ["shared-token", "shared-token"]);
});

test("does not cache expired or nearly expired grants", async () => {
  const { InstallationTokenProvider } = await providerModule;
  let now = 10_000;
  const provider = new InstallationTokenProvider(async () => ({
    token: "too-short",
    expiresAt: new Date(now + 10_000).toISOString()
  }), { now: () => now, refreshSkewMs: 60_000 });
  await assert.rejects(() => provider.getToken(7), /expired or too close/);
});

test("validates installation IDs, token values, expiry and options", async () => {
  const { InstallationTokenProvider } = await providerModule;
  const provider = new InstallationTokenProvider(async () => ({
    token: "bad token",
    expiresAt: new Date(Date.now() + 300_000).toISOString()
  }));
  await assert.rejects(() => provider.getToken(0), /positive safe integer/);
  await assert.rejects(() => provider.getToken(1), /invalid token/);
  assert.throws(() => new InstallationTokenProvider(async () => ({
    token: "x", expiresAt: new Date().toISOString()
  }), { refreshSkewMs: -1 }), /refreshSkewMs/);
});

test("invalidate and clear force a new token mint", async () => {
  const { InstallationTokenProvider } = await providerModule;
  let mints = 0;
  const provider = new InstallationTokenProvider(async () => ({
    token: `token-${++mints}`,
    expiresAt: new Date(Date.now() + 300_000).toISOString()
  }));
  assert.equal(await provider.getToken(9), "token-1");
  provider.invalidate(9);
  assert.equal(await provider.getToken(9), "token-2");
  provider.clear();
  assert.equal(await provider.getToken(9), "token-3");
});

test("invalidation and clear prevent an in-flight mint from repopulating the cache", async () => {
  const { InstallationTokenProvider } = await providerModule;
  let release;
  let releaseAfterClear;
  let mints = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const clearGate = new Promise(resolve => { releaseAfterClear = resolve; });
  const provider = new InstallationTokenProvider(async () => {
    mints += 1;
    if (mints === 1) await gate;
    if (mints === 3) await clearGate;
    return { token: `token-${mints}`, expiresAt: new Date(Date.now() + 300_000).toISOString() };
  });

  const pending = provider.getToken(77);
  await Promise.resolve();
  provider.invalidate(77);
  release();
  await assert.rejects(() => pending, /invalidated before completion/);
  assert.equal(await provider.getToken(77), "token-2");
  assert.equal(mints, 2);

  const pendingAfterClear = provider.getToken(78);
  await Promise.resolve();
  provider.clear();
  releaseAfterClear();
  await assert.rejects(() => pendingAfterClear, /invalidated before completion/);
  assert.equal(await provider.getToken(78), "token-4");
  assert.equal(mints, 4);
});

test("a new request after invalidation does not join the stale in-flight mint", async () => {
  const { InstallationTokenProvider } = await providerModule;
  let releaseFirst;
  let mints = 0;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const provider = new InstallationTokenProvider(async () => {
    mints += 1;
    const current = mints;
    if (current === 1) await firstGate;
    return { token: `token-${current}`, expiresAt: new Date(Date.now() + 300_000).toISOString() };
  });

  const stale = provider.getToken(88);
  await Promise.resolve();
  provider.invalidate(88);
  assert.equal(await provider.getToken(88), "token-2");
  releaseFirst();
  await assert.rejects(() => stale, /invalidated before completion/);
  assert.equal(await provider.getToken(88), "token-2");
  assert.equal(mints, 2);
});
