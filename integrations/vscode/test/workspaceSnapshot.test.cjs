const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const snapshotModule = import("../out/workspaceSnapshot.js");

function setup() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "uci-workspace-snapshot-"));
}

test("computes deterministic content digest independent of file creation order", async () => {
  const { buildWorkspaceSnapshotManifest } = await snapshotModule;
  const first = setup();
  const second = setup();
  try {
    fs.mkdirSync(path.join(first, "src"));
    fs.writeFileSync(path.join(first, "src", "a.ts"), "export const a = 1;");
    fs.writeFileSync(path.join(first, "README.md"), "hello");
    fs.writeFileSync(path.join(second, "README.md"), "hello");
    fs.mkdirSync(path.join(second, "src"));
    fs.writeFileSync(path.join(second, "src", "a.ts"), "export const a = 1;");
    const a = buildWorkspaceSnapshotManifest(first);
    const b = buildWorkspaceSnapshotManifest(second);
    assert.equal(a.digest, b.digest);
    assert.equal(a.fileCount, 2);
    assert.ok(a.totalBytes > 0);
  } finally {
    fs.rmSync(first, { recursive: true, force: true });
    fs.rmSync(second, { recursive: true, force: true });
  }
});

test("changes digest when source content or path changes", async () => {
  const { buildWorkspaceSnapshotManifest } = await snapshotModule;
  const root = setup();
  try {
    fs.writeFileSync(path.join(root, "main.js"), "console.log(1)");
    const original = buildWorkspaceSnapshotManifest(root);
    fs.writeFileSync(path.join(root, "main.js"), "console.log(2)");
    const changedContent = buildWorkspaceSnapshotManifest(root);
    assert.notEqual(original.digest, changedContent.digest);
    fs.renameSync(path.join(root, "main.js"), path.join(root, "renamed.js"));
    const changedPath = buildWorkspaceSnapshotManifest(root);
    assert.notEqual(changedContent.digest, changedPath.digest);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("excludes known secret files and generated/dependency directories", async () => {
  const { buildWorkspaceSnapshotManifest } = await snapshotModule;
  const root = setup();
  try {
    fs.writeFileSync(path.join(root, "main.js"), "safe");
    fs.writeFileSync(path.join(root, ".env"), "TOKEN=secret");
    fs.writeFileSync(path.join(root, "private.pem"), "private key");
    fs.mkdirSync(path.join(root, "node_modules"));
    fs.writeFileSync(path.join(root, "node_modules", "dep.js"), "dependency");
    fs.mkdirSync(path.join(root, ".git"));
    fs.writeFileSync(path.join(root, ".git", "config"), "repo config");
    const manifest = buildWorkspaceSnapshotManifest(root);
    assert.equal(manifest.fileCount, 1);
    assert.equal(manifest.totalBytes, 4);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("rejects symlinks and special files rather than following them", async () => {
  const { buildWorkspaceSnapshotManifest } = await snapshotModule;
  const root = setup();
  const outside = setup();
  try {
    fs.writeFileSync(path.join(outside, "secret.txt"), "outside");
    fs.symlinkSync(path.join(outside, "secret.txt"), path.join(root, "escape.txt"));
    assert.throws(() => buildWorkspaceSnapshotManifest(root), /symbolic links/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("fails closed on file and byte limits and invalid options", async () => {
  const { buildWorkspaceSnapshotManifest } = await snapshotModule;
  const root = setup();
  try {
    fs.writeFileSync(path.join(root, "a.txt"), "12345");
    fs.writeFileSync(path.join(root, "b.txt"), "67890");
    assert.throws(() => buildWorkspaceSnapshotManifest(root, { maxFiles: 1 }), /file limit/);
    assert.throws(() => buildWorkspaceSnapshotManifest(root, { maxBytes: 5 }), /byte limit/);
    assert.throws(() => buildWorkspaceSnapshotManifest(root, { maxFiles: 0 }), /maxFiles/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
