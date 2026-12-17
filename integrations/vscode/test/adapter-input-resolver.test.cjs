const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resolveAdapterInputPaths } = require("../out/adapterInputResolver.js");

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "uci-adapter-inputs-"));
  fs.mkdirSync(path.join(root, "src", "nested"), { recursive: true });
  fs.mkdirSync(path.join(root, "docs"), { recursive: true });
  fs.mkdirSync(path.join(root, ".git"), { recursive: true });
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  fs.writeFileSync(path.join(root, "src", "index.ts"), "export {}");
  fs.writeFileSync(path.join(root, "src", "nested", "worker.ts"), "export {}");
  fs.writeFileSync(path.join(root, "docs", "readme.md"), "# docs");
  fs.writeFileSync(path.join(root, ".env"), "TOKEN=not-for-you");
  fs.writeFileSync(path.join(root, ".git", "config"), "[remote]");
  fs.writeFileSync(path.join(root, "src", "private.pem"), "private");
  return root;
}
const declaration = {
  include: ["package.json", "src/**/*.ts", "docs/*.md"],
  required: ["package.json"], exclude: ["docs/**"],
  maxFiles: 20, maxFileBytes: 1024, maxTotalBytes: 4096, fileTypes: "utf8-text"
};

test("expands includes deterministically, applies excludes and global deny rules", async () => {
  const root = fixture();
  try {
    const result = await resolveAdapterInputPaths(root, declaration);
    assert.deepEqual(result.paths, ["package.json", "src/index.ts", "src/nested/worker.ts"]);
    assert.ok(result.scannedEntries > 0);
    assert.equal(result.totalBytes, result.paths.reduce((sum, file) => sum + fs.statSync(path.join(root, file)).size, 0));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("supports zero-directory ** matches but does not allow explicit secret-path selection", async () => {
  const root = fixture();
  try {
    const result = await resolveAdapterInputPaths(root, {
      ...declaration, include: ["src/**/*.ts", "**/.env"], required: ["src/**/*.ts"], exclude: []
    });
    assert.deepEqual(result.paths, ["src/index.ts", "src/nested/worker.ts"]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("fails when a required pattern has no eligible match after exclusions", async () => {
  const root = fixture();
  try {
    await assert.rejects(() => resolveAdapterInputPaths(root, { ...declaration, required: ["docs/*.md"] }), /Required adapter input pattern/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("enforces file, aggregate, and traversal limits", async () => {
  const root = fixture();
  try {
    await assert.rejects(() => resolveAdapterInputPaths(root, { ...declaration, maxFiles: 1 }), /file-count/);
    await assert.rejects(() => resolveAdapterInputPaths(root, { ...declaration, maxFileBytes: 1 }), /per-file/);
    await assert.rejects(() => resolveAdapterInputPaths(root, { ...declaration, maxTotalBytes: 1 }), /aggregate/);
    await assert.rejects(() => resolveAdapterInputPaths(root, declaration, { maxScannedEntries: 1 }), /scan limit/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("rejects symlinks rather than following them during discovery", async t => {
  const root = fixture();
  const outside = path.join(os.tmpdir(), "uci-adapter-input-outside-" + process.pid);
  fs.writeFileSync(outside, "outside");
  try {
    try { fs.symlinkSync(outside, path.join(root, "src", "linked.ts")); }
    catch (error) {
      if (["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) { t.skip("Symlink creation is not permitted"); return; }
      throw error;
    }
    await assert.rejects(() => resolveAdapterInputPaths(root, declaration), /symbolic links/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  }
});

test("rejects malformed declarations before scanning", async () => {
  const root = fixture();
  try {
    await assert.rejects(() => resolveAdapterInputPaths(root, { ...declaration, include: ["../outside"] }), /Invalid adapter input declaration/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
