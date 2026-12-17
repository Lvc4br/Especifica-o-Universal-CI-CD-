const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createAdapterWorkspaceSnapshot } = require("../out/workspaceSnapshot.js");

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "uci-adapter-snapshot-"));
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), '{"name":"snapshot-demo"}\n');
  fs.writeFileSync(path.join(root, "src", "index.ts"), "export const safe = true;\n");
  fs.writeFileSync(path.join(root, "src", "ignored.txt"), "not selected");
  fs.writeFileSync(path.join(root, ".env"), "TOKEN=must-not-enter-snapshot");
  return root;
}
const inputs = {
  include: ["package.json", "src/**"],
  required: ["package.json"],
  exclude: ["src/*.txt"],
  maxFiles: 10,
  maxFileBytes: 4096,
  maxTotalBytes: 8192,
  fileTypes: "utf8-text"
};

test("materializes only resolved adapter inputs and returns a verifiable immutable snapshot", async () => {
  const root = fixture();
  let snapshot;
  try {
    snapshot = await createAdapterWorkspaceSnapshot(root, inputs);
    assert.deepEqual(snapshot.manifest.files.map(entry => entry.path), ["package.json", "src/index.ts"]);
    assert.equal(fs.existsSync(path.join(snapshot.directory, ".env")), false);
    assert.equal(fs.existsSync(path.join(snapshot.directory, "src", "ignored.txt")), false);
    await snapshot.verify();
  } finally {
    if (snapshot) await snapshot.cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("required files removed between discovery and materialization fail closed", async () => {
  const root = fixture();
  try {
    fs.unlinkSync(path.join(root, "package.json"));
    await assert.rejects(() => createAdapterWorkspaceSnapshot(root, inputs), /Required adapter input pattern/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("secret-like selected content is rejected by the snapshot scanner", async () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, "src", "index.ts"), 'const password = "known-secret-value-123";\n');
    await assert.rejects(() => createAdapterWorkspaceSnapshot(root, inputs), /content scanner/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
