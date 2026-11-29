const test = require("node:test");
const assert = require("node:assert/strict");
const providerModule = import("../dist/installation-client-provider.js");

test("requests a client scoped to the requested installation", async () => {
  const { InstallationClientProvider } = await providerModule;
  const calls = [];
  const client = { rest: { checks: {} } };
  const provider = new InstallationClientProvider({
    async getInstallationOctokit(id) {
      calls.push(id);
      return client;
    }
  });
  assert.equal(await provider.forInstallation(456), client);
  assert.deepEqual(calls, [456]);
});

test("validates installation IDs before invoking the host factory", async () => {
  const { InstallationClientProvider } = await providerModule;
  let calls = 0;
  const provider = new InstallationClientProvider({
    async getInstallationOctokit() {
      calls += 1;
      return {};
    }
  });
  for (const invalid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN]) {
    await assert.rejects(() => provider.forInstallation(invalid), /positive safe integer/);
  }
  assert.equal(calls, 0);
});

test("propagates host authentication failures without exposing credentials", async () => {
  const { InstallationClientProvider } = await providerModule;
  const failure = new Error("installation authentication failed");
  const provider = new InstallationClientProvider({
    async getInstallationOctokit() {
      throw failure;
    }
  });
  await assert.rejects(
    () => provider.forInstallation(456),
    error => error === failure
  );
});

test("does not share clients across different installations", async () => {
  const { InstallationClientProvider } = await providerModule;
  const provider = new InstallationClientProvider({
    async getInstallationOctokit(id) {
      return { installationId: id };
    }
  });
  const [first, second] = await Promise.all([
    provider.forInstallation(100),
    provider.forInstallation(200)
  ]);
  assert.deepEqual(first, { installationId: 100 });
  assert.deepEqual(second, { installationId: 200 });
});
