const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const auditModule = import("../out/executionAuditStore.js");

const digest = "f".repeat(64);
function event(overrides = {}) {
  return {
    type: "request-prepared",
    occurredAt: "2026-11-29T20:00:00.000Z",
    requestDigest: digest,
    workspaceIdentityDigest: digest,
    workspaceSnapshotDigest: digest,
    sourceDigest: digest,
    catalogDigest: digest,
    policyRevision: "local-v1",
    adapterId: "node-build",
    ...overrides
  };
}
function tempDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "uci-execution-audit-"));
}

test("creates a private append-only JSONL hash chain and resumes sequence after restart", async () => {
  const { ExecutionAuditStore } = await auditModule;
  const directory = tempDirectory();
  try {
    const store = new ExecutionAuditStore(directory);
    assert.throws(() => store.append(event()), /initialized/);
    store.initialize();
    const first = store.append(event());
    const second = store.append(event({ type: "approval-granted", grantId: "grant-123" }));
    assert.equal(first.sequence, 1);
    assert.equal(first.previousHash, "0".repeat(64));
    assert.equal(second.sequence, 2);
    assert.equal(second.previousHash, first.eventHash);
    assert.equal(store.getLastSequence(), 2);

    const reopened = new ExecutionAuditStore(directory);
    reopened.initialize();
    assert.equal(reopened.getLastSequence(), 2);
    const third = reopened.append(event({ type: "execution-started" }));
    assert.equal(third.sequence, 3);
    assert.equal(third.previousHash, second.eventHash);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("detects tampered records and malformed JSON on initialization", async () => {
  const { ExecutionAuditStore } = await auditModule;
  const directory = tempDirectory();
  try {
    const store = new ExecutionAuditStore(directory);
    store.initialize();
    store.append(event());
    const file = path.join(directory, "execution-audit.jsonl");
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    record.policyRevision = "tampered-policy";
    fs.writeFileSync(file, JSON.stringify(record) + "\n");
    assert.throws(() => new ExecutionAuditStore(directory).initialize(), /hash chain verification failed/);
    fs.writeFileSync(file, "{broken-json\n");
    assert.throws(() => new ExecutionAuditStore(directory).initialize(), /malformed JSON/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("rejects raw commands, output, secrets and unknown event fields", async () => {
  const { ExecutionAuditStore } = await auditModule;
  const directory = tempDirectory();
  try {
    const store = new ExecutionAuditStore(directory);
    store.initialize();
    assert.throws(() => store.append({ ...event(), command: "curl secret" }), /forbidden field/);
    assert.throws(() => store.append({ ...event(), stdout: "sensitive output" }), /forbidden field/);
    assert.throws(() => store.append({ ...event(), token: "secret-token" }), /forbidden field/);
    assert.throws(() => store.append({ ...event(), requestDigest: "not-a-digest" }), /SHA-256/);
    assert.throws(() => store.append({ ...event(), outcome: "raw-secret-value" }), /outcome is invalid/);
    assert.throws(() => store.append({ ...event(), policyRevision: "Bearer-secret-token" }), /policy revision is invalid/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("enforces audit size limits without silently truncating the chain", async () => {
  const { ExecutionAuditStore } = await auditModule;
  const directory = tempDirectory();
  try {
    const store = new ExecutionAuditStore(directory, 1024);
    store.initialize();
    let appended = 0;
    while (true) {
      try {
        store.append(event({ outcome: "approved" }));
        appended += 1;
      } catch (error) {
        assert.match(error.message, /capacity reached/);
        break;
      }
    }
    assert.ok(appended > 0);
    assert.equal(store.getLastSequence(), appended);
    const reopened = new ExecutionAuditStore(directory, 1024);
    reopened.initialize();
    assert.equal(reopened.getLastSequence(), appended);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("rejects symlink audit files and invalid storage settings", async () => {
  const { ExecutionAuditStore } = await auditModule;
  const directory = tempDirectory();
  const outside = tempDirectory();
  try {
    assert.throws(() => new ExecutionAuditStore(directory, 100), /maxBytes/);
    fs.writeFileSync(path.join(outside, "external.jsonl"), "");
    fs.symlinkSync(path.join(outside, "external.jsonl"), path.join(directory, "execution-audit.jsonl"));
    assert.throws(() => new ExecutionAuditStore(directory).initialize(), /regular file/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test("rejects unknown audit fields even when an attacker recomputes the record hash", async () => {
  const { ExecutionAuditStore } = await auditModule;
  const { createHash } = require("node:crypto");
  const directory = tempDirectory();
  const canonical = value => {
    if (value === null || typeof value !== "object") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
    return "{" + Object.keys(value).sort().map(key =>
      JSON.stringify(key) + ":" + canonical(value[key])
    ).join(",") + "}";
  };
  try {
    const store = new ExecutionAuditStore(directory);
    store.initialize();
    store.append(event());
    const file = path.join(directory, "execution-audit.jsonl");
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    record.accessToken = "must-not-be-stored";
    const unsigned = { ...record };
    delete unsigned.eventHash;
    record.eventHash = createHash("sha256").update(canonical(unsigned)).digest("hex");
    fs.writeFileSync(file, JSON.stringify(record) + "\n");
    assert.throws(() => new ExecutionAuditStore(directory).initialize(), /hash chain verification failed/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("serializes separate extension-host stores and preserves one monotonic sequence", async () => {
  const { ExecutionAuditStore } = await auditModule;
  const directory = tempDirectory();
  try {
    const first = new ExecutionAuditStore(directory);
    const second = new ExecutionAuditStore(directory);
    first.initialize();
    second.initialize();
    assert.equal(first.append(event({ outcome: "approved" })).sequence, 1);
    assert.equal(second.append(event({ outcome: "denied" })).sequence, 2);
    assert.equal(first.append(event({ outcome: "started" })).sequence, 3);
    const reopened = new ExecutionAuditStore(directory);
    reopened.initialize();
    assert.equal(reopened.getLastSequence(), 3);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("fails closed while another live host owns the audit lock", async () => {
  const { ExecutionAuditStore } = await auditModule;
  const directory = tempDirectory();
  try {
    const store = new ExecutionAuditStore(directory);
    store.initialize();
    fs.writeFileSync(path.join(directory, "execution-audit.jsonl.lock"), JSON.stringify({
      pid: process.pid, createdAt: new Date().toISOString()
    }));
    assert.throws(() => store.append(event()), /busy in another extension host|still running/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("recovers a stale lock only after its recorded process is gone", async () => {
  const { ExecutionAuditStore } = await auditModule;
  const directory = tempDirectory();
  try {
    const store = new ExecutionAuditStore(directory);
    store.initialize();
    const lockPath = path.join(directory, "execution-audit.jsonl.lock");
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999999, createdAt: "old" }));
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(lockPath, old, old);
    assert.equal(store.append(event()).sequence, 1);
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
