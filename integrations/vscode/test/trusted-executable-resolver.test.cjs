const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { TrustedExecutableResolver } = require("../out/trustedExecutableResolver.js");

test("resolves only an explicitly configured absolute executable path", async () => {
  const resolver = new TrustedExecutableResolver({ node: process.execPath });
  assert.equal(await resolver.resolve("node"), await fs.realpath(process.execPath));
});

test("does not search PATH or accept unknown executable IDs", async () => {
  const resolver = new TrustedExecutableResolver({ node: process.execPath });
  await assert.rejects(() => resolver.resolve("npm"), /No trusted absolute path is configured/);
  await assert.rejects(() => resolver.resolve("node;whoami"), /Executable ID is invalid/);
});

test("rejects relative, malformed and oversized path mappings", () => {
  assert.throws(() => new TrustedExecutableResolver({ node: "node" }), /absolute/);
  assert.throws(() => new TrustedExecutableResolver({ "../node": process.execPath }), /ID is invalid/);
  assert.throws(() => new TrustedExecutableResolver({ node: "x".repeat(5000) }), /absolute/);
});

test("rejects configured directories instead of executable files", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "uci-executable-dir-"));
  try {
    const resolver = new TrustedExecutableResolver({ node: directory });
    await assert.rejects(() => resolver.resolve("node"), /not a regular file/);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("rejects invalid mapping containers", () => {
  assert.throws(() => new TrustedExecutableResolver(null), /must be an object/);
  assert.throws(() => new TrustedExecutableResolver([]), /must be an object/);
});

test("rejects non-executable files on POSIX hosts", async () => {
  if (process.platform === "win32") return;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "uci-nonexec-"));
  const file = path.join(directory, "not-executable");
  try {
    await fs.writeFile(file, "not a binary", { mode: 0o600 });
    await fs.chmod(file, 0o600);
    const resolver = new TrustedExecutableResolver({ tool: file });
    await assert.rejects(() => resolver.resolve("tool"));
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("rejects non-plain mapping containers", () => {
  assert.throws(() => new TrustedExecutableResolver(new Date()), /plain host-owned object/);
});

test("returns host-owned prefix arguments for interpreter-based executables", async () => {
  const resolver = new TrustedExecutableResolver({
    npm: { path: process.execPath, prefixArgs: ["C:/node/npm-cli.js", "--no-warnings"] }
  });
  const resolved = await resolver.resolveDefinition("npm");
  assert.equal(resolved.path, await fs.realpath(process.execPath));
  assert.deepEqual(resolved.prefixArgs, ["C:/node/npm-cli.js", "--no-warnings"]);
  assert.equal(await resolver.resolve("npm"), resolved.path);
});

test("rejects unsafe prefix argument definitions", () => {
  assert.throws(() => new TrustedExecutableResolver({
    npm: { path: process.execPath, prefixArgs: ["--ok", "\\u0000bad"] }
  }), /prefix arguments/);
  assert.throws(() => new TrustedExecutableResolver({
    npm: { path: process.execPath, prefixArgs: Array(33).fill("x") }
  }), /prefix arguments/);
  assert.throws(() => new TrustedExecutableResolver({
    npm: { path: process.execPath, prefixArgs: [], shell: true }
  }), /unsupported properties/);
});
