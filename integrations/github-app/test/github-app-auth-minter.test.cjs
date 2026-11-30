const test = require("node:test");
const assert = require("node:assert/strict");
const minterModule = import("../dist/github-app-auth-minter.js");

test("adapts an injected Octokit-compatible auth factory to installation token grants", async () => {
  const { createGitHubAppInstallationTokenMinter } = await minterModule;
  const calls = [];
  const minter = createGitHubAppInstallationTokenMinter({
    appId: 123,
    privateKey: "test-private-key",
    createAuth(options) {
      calls.push({ kind: "factory", options });
      return {
        async auth(input) {
          calls.push({ kind: "auth", input });
          return { token: "short-lived-token", expiresAt: "2026-11-30T00:00:00.000Z" };
        }
      };
    }
  });
  assert.deepEqual(await minter(456), {
    token: "short-lived-token",
    expiresAt: "2026-11-30T00:00:00.000Z"
  });
  assert.deepEqual(calls, [
    { kind: "factory", options: { appId: 123, privateKey: "test-private-key" } },
    { kind: "auth", input: { type: "installation", installationId: 456 } }
  ]);
});

test("rejects invalid app configuration and factory output", async () => {
  const { createGitHubAppInstallationTokenMinter } = await minterModule;
  const valid = { appId: 1, privateKey: "private-key", createAuth: () => ({ auth: async () => ({
    token: "token", expiresAt: "2026-11-30T00:00:00.000Z"
  }) }) };
  assert.throws(() => createGitHubAppInstallationTokenMinter({ ...valid, appId: 0 }), /appId/);
  assert.throws(() => createGitHubAppInstallationTokenMinter({ ...valid, privateKey: " " }), /private key/);
  assert.throws(() => createGitHubAppInstallationTokenMinter({ ...valid, createAuth: undefined }), /factory/);
  assert.throws(() => createGitHubAppInstallationTokenMinter({ ...valid, createAuth: () => null }), /invalid strategy/);
});

test("validates installation ID before calling the auth strategy", async () => {
  const { createGitHubAppInstallationTokenMinter } = await minterModule;
  let calls = 0;
  const minter = createGitHubAppInstallationTokenMinter({
    appId: 1, privateKey: "key",
    createAuth: () => ({ auth: async () => {
      calls += 1;
      return { token: "token", expiresAt: "2026-11-30T00:00:00.000Z" };
    } })
  });
  await assert.rejects(() => minter(-1), /installationId/);
  assert.equal(calls, 0);
});

test("rejects malformed grants without leaking token material", async () => {
  const { createGitHubAppInstallationTokenMinter } = await minterModule;
  const minter = createGitHubAppInstallationTokenMinter({
    appId: 1, privateKey: "key",
    createAuth: () => ({ auth: async () => ({ token: "token" }) })
  });
  await assert.rejects(() => minter(2), /invalid installation grant/);
});
