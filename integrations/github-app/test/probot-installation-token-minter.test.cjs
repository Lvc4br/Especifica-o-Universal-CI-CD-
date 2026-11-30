const test = require("node:test");
const assert = require("node:assert/strict");
const minterModule = import("../dist/probot-installation-token-minter.js");

test("adapts Probot installation auth to the token provider without widening permissions", async () => {
  const { createProbotInstallationTokenMinter } = await minterModule;
  const calls = [];
  const minter = createProbotInstallationTokenMinter(async installationId => {
    calls.push(installationId);
    return { token: "short-lived-token", expiresAt: "2026-11-30T01:00:00.000Z" };
  });
  assert.deepEqual(await minter(123), {
    token: "short-lived-token",
    expiresAt: "2026-11-30T01:00:00.000Z"
  });
  assert.deepEqual(calls, [123]);
});

test("rejects invalid installation IDs and malformed Probot auth results", async () => {
  const { createProbotInstallationTokenMinter } = await minterModule;
  const minter = createProbotInstallationTokenMinter(async () => ({
    token: "token", expiresAt: "2026-11-30T01:00:00.000Z"
  }));
  await assert.rejects(minter(0), /positive safe integer/);
  for (const result of [
    { token: "", expiresAt: "2026-11-30T01:00:00.000Z" },
    { token: "bad token", expiresAt: "2026-11-30T01:00:00.000Z" },
    { token: "token\nvalue", expiresAt: "2026-11-30T01:00:00.000Z" },
    { token: "token", expiresAt: "not-a-date" },
    undefined
  ]) {
    const invalid = createProbotInstallationTokenMinter(async () => result);
    await assert.rejects(invalid(123), /invalid installation token/);
  }
});

test("propagates Probot auth failures without logging or rewriting them", async () => {
  const { createProbotInstallationTokenMinter } = await minterModule;
  const failure = new Error("installation token unavailable");
  const minter = createProbotInstallationTokenMinter(async () => { throw failure; });
  await assert.rejects(minter(123), error => error === failure);
  assert.throws(() => createProbotInstallationTokenMinter(null), /auth callback/);
});
