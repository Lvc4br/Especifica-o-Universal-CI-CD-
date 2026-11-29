const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const catalogModule = require("../out/trustedAdapterCatalog.js");

const repoCatalogPath = path.resolve(__dirname, "../../../Schemas/adapter-catalog.json");

async function loadRepoCatalog() {
  const raw = await fs.readFile(repoCatalogPath, "utf8");
  const { parseTrustedAdapterCatalog } = await catalogModule;
  return { raw, catalog: parseTrustedAdapterCatalog(raw) };
}

test("parses the packaged canonical catalog and computes a SHA-256 digest", async () => {
  const { raw, catalog } = await loadRepoCatalog();
  assert.equal(catalog.schemaVersion, "1.0");
  assert.equal(catalog.adapters.length, 45);
  assert.match(catalog.digest, /^[a-f0-9]{64}$/);
  assert.equal(catalog.digest, require("node:crypto").createHash("sha256").update(raw, "utf8").digest("hex"));
});

test("resolves a workflow step only by exact catalog tool and argument match", async () => {
  const { catalog } = await loadRepoCatalog();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "uci-catalog-match-"));
  try {
    const adapter = await catalog.resolveAdapter({
      id: "lint", run: { executable: "ruff", args: ["check", "."] }
    }, root);
    assert.equal(adapter.id, "python-lint");
    assert.equal(adapter.version, "1.0.0");
    assert.equal(adapter.catalogDigest, catalog.digest);
    const invocation = await adapter.buildInvocation({
      id: "lint", run: { executable: "ruff", args: ["check", "."] }
    }, root);
    assert.deepEqual(invocation, {
      executableId: "ruff", args: ["check", "."],
      workingDirectory: root, environmentKeys: []
    });
    assert.equal(adapter.mayRunProjectCode, true);
    assert.equal(adapter.effectsKnown, true);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("does not resolve arbitrary executable or altered arguments from the graph", async () => {
  const { catalog } = await loadRepoCatalog();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "uci-catalog-deny-"));
  try {
    assert.equal(await catalog.resolveAdapter({
      id: "lint", run: { executable: "attacker-command", args: ["check", "."] }
    }, root), undefined);
    assert.equal(await catalog.resolveAdapter({
      id: "lint", run: { executable: "ruff", args: ["check", ".", "--unsafe"] }
    }, root), undefined);
    assert.equal(await catalog.resolveAdapter({
      id: "lint", run: { executable: "ruff", args: ["check", "."], env: { TOKEN: "secret" } }
    }, root), undefined);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("resolves Java Maven/Gradle variants from physical project markers", async () => {
  const { catalog } = await loadRepoCatalog();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "uci-catalog-variants-"));
  try {
    await fs.writeFile(path.join(root, "pom.xml"), "<project/>");
    const maven = await catalog.resolveAdapter({
      id: "check", run: { executable: "mvn", args: ["validate"] }
    }, root);
    assert.equal(maven.id, "java-check");
    const invocation = await maven.buildInvocation({
      id: "check", run: { executable: "mvn", args: ["validate"] }
    }, root);
    assert.equal(invocation.executableId, "mvn");
    assert.deepEqual(invocation.args, ["validate"]);

    await fs.rm(path.join(root, "pom.xml"));
    const gradle = await catalog.resolveAdapter({
      id: "java-check", run: { executable: "gradle", args: ["check"] }
    }, root);
    assert.equal(gradle.id, "java-check");
    assert.equal((await gradle.buildInvocation({
      id: "java-check", run: { executable: "gradle", args: ["check"] }
    }, root)).executableId, "gradle");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("rejects symlinked project markers that escape the physical workspace", async () => {
  const { catalog } = await loadRepoCatalog();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "uci-catalog-symlink-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "uci-catalog-outside-"));
  try {
    await fs.writeFile(path.join(outside, "pom.xml"), "<project/>");
    await fs.symlink(path.join(outside, "pom.xml"), path.join(root, "pom.xml"));
    await assert.rejects(() => catalog.resolveAdapter({
      id: "check", run: { executable: "mvn", args: ["validate"] }
    }, root), /outside the physical workspace/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});

test("rejects duplicate/ambiguous catalog mappings and malformed catalogs", async () => {
  const { parseTrustedAdapterCatalog } = await catalogModule;
  const duplicate = {
    schemaVersion: "1.0", kind: "universal-adapter-catalog",
    adapters: [
      { id: "tool-one", ecosystem: "node", category: "test", tool: "node", arguments: ["--test"] },
      { id: "tool-two", ecosystem: "node", category: "test", tool: "node", arguments: ["--test"] }
    ]
  };
  const ambiguous = parseTrustedAdapterCatalog(JSON.stringify(duplicate));
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "uci-catalog-ambiguous-"));
  try {
    await assert.rejects(() => ambiguous.resolveAdapter({
      id: "run", run: { executable: "node", args: ["--test"] }
    }, root), /multiple trusted catalog adapters/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }

  await assert.throws(() => parseTrustedAdapterCatalog("{"), /valid JSON/);
  await assert.throws(() => parseTrustedAdapterCatalog(JSON.stringify({
    ...duplicate, adapters: [{ ...duplicate.adapters[0], unexpected: true }]
  })), /invalid adapter object/);
  await assert.throws(() => parseTrustedAdapterCatalog(JSON.stringify({
    schemaVersion: "1.0", kind: "universal-adapter-catalog",
    adapters: [{ id: "java-tool", ecosystem: "java", category: "build",
      variants: [{ when: { fileExists: "../outside" }, tool: "mvn", arguments: [] },
        { when: { default: true }, tool: "gradle", arguments: [] }] }]
  })), /unsafe fileExists marker/);
});

test("loads the catalog only from the installed extension package", async () => {
  const { loadTrustedAdapterCatalog } = await catalogModule;
  const extensionRoot = await fs.mkdtemp(path.join(os.tmpdir(), "uci-extension-root-"));
  const staged = path.join(extensionRoot, "out", "node_modules", "@universal-cicd", "contracts");
  try {
    await fs.mkdir(staged, { recursive: true });
    await fs.copyFile(repoCatalogPath, path.join(staged, "adapter-catalog.json"));
    const catalog = await loadTrustedAdapterCatalog(extensionRoot);
    assert.equal(catalog.adapters.length, 45);
    assert.match(catalog.digest, /^[a-f0-9]{64}$/);
  } finally { await fs.rm(extensionRoot, { recursive: true, force: true }); }
});

test("rejects a packaged catalog symlink that resolves outside the extension", async () => {
  const { loadTrustedAdapterCatalog } = await catalogModule;
  const extensionRoot = await fs.mkdtemp(path.join(os.tmpdir(), "uci-extension-root-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "uci-extension-outside-"));
  const staged = path.join(extensionRoot, "out", "node_modules", "@universal-cicd", "contracts");
  try {
    await fs.mkdir(staged, { recursive: true });
    await fs.symlink(repoCatalogPath, path.join(staged, "adapter-catalog.json"));
    await assert.rejects(() => loadTrustedAdapterCatalog(extensionRoot), /outside the installed extension/);
  } finally {
    await fs.rm(extensionRoot, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});
