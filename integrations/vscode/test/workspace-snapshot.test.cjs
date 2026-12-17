const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  createWorkspaceSnapshot,
  verifyWorkspaceSnapshot
} = require("../out/workspaceSnapshot.js");

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "uci-snapshot-source-"));
  fs.writeFileSync(path.join(root, "package.json"), '{"name":"demo"}\n');
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "index.js"), "console.log('safe');\n");
  return root;
}

test("creates a deterministic-content snapshot from explicit paths only and verifies it", async () => {
  const root = fixture();
  let snapshot;
  try {
    fs.writeFileSync(path.join(root, "ignored.txt"), "not selected");
    snapshot = await createWorkspaceSnapshot(root, ["src/index.js", "package.json"]);
    assert.deepEqual(snapshot.manifest.files.map(file => file.path), ["package.json", "src/index.js"]);
    assert.equal(fs.readFileSync(path.join(snapshot.directory, "package.json"), "utf8"), '{"name":"demo"}\n');
    assert.equal(fs.existsSync(path.join(snapshot.directory, "ignored.txt")), false);
    await snapshot.verify();
    await verifyWorkspaceSnapshot(snapshot.directory, snapshot.manifest);
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(snapshot.directory).mode & 0o777, 0o500);
      assert.equal(fs.statSync(path.join(snapshot.directory, "src")).mode & 0o777, 0o500);
      assert.equal(fs.statSync(path.join(snapshot.directory, "src", "index.js")).mode & 0o777, 0o400);
    }
  } finally {
    if (snapshot) await snapshot.cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects empty, duplicate, absolute, traversal, backslash and Windows drive paths", async () => {
  const root = fixture();
  try {
    for (const paths of [[], ["package.json", "package.json"], ["Package.json", "package.json"], ["/etc/passwd"], ["../outside"], ["src\\index.js"], ["C:/secret"], ["CON.txt"], ["é.txt"]]) {
      await assert.rejects(() => createWorkspaceSnapshot(root, paths));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects known credential paths and content-based secret indicators", async () => {
  const root = fixture();
  try {
    fs.writeFileSync(path.join(root, ".env"), "TOKEN=abc");
    fs.writeFileSync(path.join(root, "src", "settings.js"), 'const password = "very-secret-value";');
    await assert.rejects(() => createWorkspaceSnapshot(root, [".env"]), /sensitive path/);
    await assert.rejects(() => createWorkspaceSnapshot(root, ["src/settings.js"]), /content scanner/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects symbolic links and non-regular files", async t => {
  const root = fixture();
  const outside = path.join(os.tmpdir(), "uci-snapshot-outside-" + process.pid);
  fs.writeFileSync(outside, "outside");
  try {
    try {
      fs.symlinkSync(outside, path.join(root, "linked.txt"));
    } catch (error) {
      if (error.code === "EPERM" || error.code === "EACCES") {
        t.skip("Symlink creation is not permitted in this environment");
        return;
      }
      throw error;
    }
    await assert.rejects(() => createWorkspaceSnapshot(root, ["linked.txt"]), /symbolic links|regular files/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  }
});

test("enforces file count, per-file and aggregate byte limits", async () => {
  const root = fixture();
  try {
    await assert.rejects(() => createWorkspaceSnapshot(root, ["package.json", "src/index.js"], { maxFiles: 1 }), /file-count/);
    await assert.rejects(() => createWorkspaceSnapshot(root, ["package.json"], { maxFileBytes: 2 }), /per-file/);
    await assert.rejects(() => createWorkspaceSnapshot(root, ["package.json", "src/index.js"], { maxTotalBytes: 4 }), /aggregate/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("detects snapshot content mutation before execution", async () => {
  const root = fixture();
  let snapshot;
  try {
    snapshot = await createWorkspaceSnapshot(root, ["package.json"]);
    fs.chmodSync(path.join(snapshot.directory, "package.json"), 0o600);
    fs.writeFileSync(path.join(snapshot.directory, "package.json"), '{"name":"evil"}\n');
    await assert.rejects(() => snapshot.verify(), /metadata changed|digest mismatch|permissions changed/);
  } finally {
    if (snapshot) await snapshot.cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("detects unexpected files added to the snapshot tree", async () => {
  const root = fixture();
  let snapshot;
  try {
    snapshot = await createWorkspaceSnapshot(root, ["package.json"]);
    fs.chmodSync(snapshot.directory, 0o700);
    fs.writeFileSync(path.join(snapshot.directory, "injected.txt"), "unexpected");
    fs.chmodSync(snapshot.directory, 0o500);
    await assert.rejects(() => snapshot.verify(), /unexpected or missing files/);
  } finally {
    if (snapshot) await snapshot.cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("detects hard links created inside a snapshot after materialization", async t => {
  const root = fixture();
  let snapshot;
  const externalLink = path.join(os.tmpdir(), "uci-snapshot-hardlink-" + process.pid);
  try {
    snapshot = await createWorkspaceSnapshot(root, ["package.json"]);
    try {
      fs.linkSync(path.join(snapshot.directory, "package.json"), externalLink);
    } catch (error) {
      if (["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) {
        t.skip("Hard links are not supported in this environment");
        return;
      }
      throw error;
    }
    await assert.rejects(() => snapshot.verify(), /hard link/);
  } finally {
    if (snapshot) await snapshot.cleanup();
    fs.rmSync(externalLink, { force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("detects unexpected empty directories and altered directory permissions", async () => {
  const root = fixture();
  let snapshot;
  try {
    snapshot = await createWorkspaceSnapshot(root, ["package.json"]);
    fs.chmodSync(snapshot.directory, 0o700);
    fs.mkdirSync(path.join(snapshot.directory, "empty"), { mode: 0o500 });
    fs.chmodSync(snapshot.directory, 0o500);
    await assert.rejects(() => snapshot.verify(), /unexpected or missing files or directories/);
    if (process.platform !== "win32") {
      fs.chmodSync(snapshot.directory, 0o700);
      fs.chmodSync(path.join(snapshot.directory, "empty"), 0o700);
      fs.rmdirSync(path.join(snapshot.directory, "empty"));
      fs.chmodSync(snapshot.directory, 0o700);
      await assert.rejects(() => snapshot.verify(), /root permissions changed/);
    }
  } finally {
    if (snapshot) await snapshot.cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("rejects hard-linked workspace inputs", async t => {
  const root = fixture();
  try {
    try {
      fs.linkSync(path.join(root, "package.json"), path.join(root, "linked-package.json"));
    } catch (error) {
      if (["EPERM", "EACCES", "ENOTSUP"].includes(error.code)) {
        t.skip("Hard links are not supported in this environment");
        return;
      }
      throw error;
    }
    await assert.rejects(() => createWorkspaceSnapshot(root, ["linked-package.json"]), /hard-linked/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("cleanup is idempotent", async () => {
  const root = fixture();
  const snapshot = await createWorkspaceSnapshot(root, ["package.json"]);
  await snapshot.cleanup();
  await snapshot.cleanup();
  assert.equal(fs.existsSync(snapshot.directory), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test("rejects malformed snapshot manifests", async () => {
  const root = fixture();
  let snapshot;
  try {
    snapshot = await createWorkspaceSnapshot(root, ["package.json", "src/index.js"]);
    await assert.rejects(
      () => verifyWorkspaceSnapshot(snapshot.directory, { ...snapshot.manifest, snapshotId: "not-a-uuid" }),
      /manifest is invalid/
    );
    await assert.rejects(
      () => verifyWorkspaceSnapshot(snapshot.directory, { ...snapshot.manifest, files: [{ path: "package.json", size: -1, sha256: "bad" }] }),
      /manifest entry is invalid/
    );
    await assert.rejects(
      () => verifyWorkspaceSnapshot(snapshot.directory, {
        ...snapshot.manifest,
        files: [snapshot.manifest.files[0], snapshot.manifest.files[0]]
      }),
      /unique and bytewise sorted/
    );
    await assert.rejects(
      () => verifyWorkspaceSnapshot(snapshot.directory, {
        ...snapshot.manifest,
        files: [
          snapshot.manifest.files[0],
          { ...snapshot.manifest.files[0], path: "PACKAGE.JSON" }
        ]
      }),
      /unique and bytewise sorted/
    );
    await assert.rejects(
      () => verifyWorkspaceSnapshot(snapshot.directory, {
        ...snapshot.manifest,
        files: [...snapshot.manifest.files].reverse()
      }),
      /unique and bytewise sorted/
    );
    await assert.rejects(
      () => verifyWorkspaceSnapshot(snapshot.directory, {
        ...snapshot.manifest,
        files: [{ ...snapshot.manifest.files[0], path: ".env" }]
      }),
      /sensitive path/
    );
    await assert.rejects(
      () => verifyWorkspaceSnapshot(snapshot.directory, {
        ...snapshot.manifest,
        files: [{ ...snapshot.manifest.files[0], size: 10 * 1024 * 1024 + 1 }]
      }),
      /manifest entry is invalid/
    );
  } finally {
    if (snapshot) await snapshot.cleanup();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("detects common cloud and API credential formats in otherwise ordinary files", async () => {
  const root = fixture();
  try {
    const examples = [
      "aws_secret_access_key = ABCDEFGHIJKLMNOPQRSTUVWXYZ123456",
      "const key = 'AIza123456789012345678901234567890123456';",
      "const token = 'sk-abcdefghijklmnopqrstuvwxyz123456';"
    ];
    for (let index = 0; index < examples.length; index += 1) {
      const file = "src/credential-" + index + ".txt";
      fs.writeFileSync(path.join(root, file), examples[index]);
      await assert.rejects(() => createWorkspaceSnapshot(root, [file]), /content scanner/);
      fs.unlinkSync(path.join(root, file));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("removes partial snapshots when any later input is rejected", async () => {
  const root = fixture();
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "uci-snapshot-temp-"));
  try {
    await assert.rejects(
      () => createWorkspaceSnapshot(root, ["package.json", "z-missing.js"], { tempRoot }),
      /ENOENT|no such file/i
    );
    assert.deepEqual(fs.readdirSync(tempRoot), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});
