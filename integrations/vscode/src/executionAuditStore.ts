import { createHash } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeSync
} from "node:fs";
import { dirname, join, resolve } from "node:path";

export type ExecutionAuditEventType =
  | "request-prepared"
  | "approval-granted"
  | "approval-denied"
  | "authorization-denied"
  | "execution-started"
  | "execution-completed"
  | "execution-failed"
  | "execution-cancelled";

export interface ExecutionAuditEventInput {
  type: ExecutionAuditEventType;
  occurredAt: string;
  requestDigest: string;
  workspaceIdentityDigest: string;
  workspaceSnapshotDigest: string;
  sourceDigest: string;
  catalogDigest: string;
  policyRevision: string;
  adapterId: string;
  grantId?: string;
  outcome?: string;
}

export interface ExecutionAuditRecord extends ExecutionAuditEventInput {
  schemaVersion: 1;
  sequence: number;
  previousHash: string;
  eventHash: string;
}

const ZERO_HASH = "0".repeat(64);
const EVENT_TYPES = new Set<ExecutionAuditEventType>([
  "request-prepared", "approval-granted", "approval-denied",
  "authorization-denied", "execution-started", "execution-completed",
  "execution-failed", "execution-cancelled"
]);
const OUTCOMES = new Set(["approved", "declined-or-cancelled", "authorized", "denied", "started", "completed", "failed", "cancelled", "timeout", "stale"]);
const INPUT_KEYS = new Set([
  "type", "occurredAt", "requestDigest", "workspaceIdentityDigest", "workspaceSnapshotDigest",
  "sourceDigest", "catalogDigest", "policyRevision", "adapterId",
  "grantId", "outcome"
]);

function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return "{" + Object.keys(record).sort().map(key =>
      JSON.stringify(key) + ":" + canonicalJson(record[key])
    ).join(",") + "}";
  }
  throw new TypeError("Audit record contains a non-JSON value");
}
function hash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value), "utf8").digest("hex");
}
function isDigest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}
function validateInput(input: ExecutionAuditEventInput): void {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("Audit event is required");
  for (const key of Object.keys(input)) {
    if (!INPUT_KEYS.has(key)) throw new TypeError("Audit event contains a forbidden field: " + key);
  }
  if (!EVENT_TYPES.has(input.type)) throw new TypeError("Audit event type is invalid");
  if (typeof input.occurredAt !== "string" || !Number.isFinite(Date.parse(input.occurredAt)) ||
      !/^\d{4}-\d{2}-\d{2}T/.test(input.occurredAt)) {
    throw new TypeError("Audit event timestamp is invalid");
  }
  for (const [key, value] of [
    ["requestDigest", input.requestDigest],
    ["workspaceIdentityDigest", input.workspaceIdentityDigest],
    ["workspaceSnapshotDigest", input.workspaceSnapshotDigest],
    ["sourceDigest", input.sourceDigest],
    ["catalogDigest", input.catalogDigest]
  ] as const) {
    if (!isDigest(value)) throw new TypeError(key + " must be a SHA-256 digest");
  }
  if (typeof input.policyRevision !== "string" ||
      !/^[a-z0-9][a-z0-9._:-]{0,127}$/.test(input.policyRevision)) {
    throw new TypeError("Audit policy revision is invalid");
  }
  if (typeof input.adapterId !== "string" || !/^[a-z][a-z0-9-]{1,63}$/.test(input.adapterId)) {
    throw new TypeError("Audit adapter ID is invalid");
  }
  if (input.grantId !== undefined &&
      (typeof input.grantId !== "string" || !/^[A-Za-z0-9-]{1,128}$/.test(input.grantId))) {
    throw new TypeError("Audit grant ID is invalid");
  }
  if (input.outcome !== undefined &&
      (typeof input.outcome !== "string" || !OUTCOMES.has(input.outcome))) {
    throw new TypeError("Audit outcome is invalid");
  }
}

export class ExecutionAuditStore {
  readonly filePath: string;
  private initialized = false;
  private sequence = 0;
  private previousHash = ZERO_HASH;

  constructor(storageDirectory: string, private readonly maxBytes = 10 * 1024 * 1024) {
    if (typeof storageDirectory !== "string" || !storageDirectory.trim()) {
      throw new TypeError("Audit storage directory is required");
    }
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > 100 * 1024 * 1024) {
      throw new TypeError("Audit maxBytes must be between 1 KB and 100 MB");
    }
    this.filePath = resolve(storageDirectory, "execution-audit.jsonl");
  }

  initialize(): void {
    if (this.initialized) return;
    const directory = dirname(this.filePath);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const directoryInfo = lstatSync(directory);
    if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory()) {
      throw new Error("Audit storage directory must be a real directory");
    }
    const canonicalDirectory = realpathSync(directory);
    if (join(canonicalDirectory, "execution-audit.jsonl") !== this.filePath) {
      throw new Error("Audit storage path is not canonical");
    }
    this.withExclusiveLock(() => this.loadAndVerify());
    this.initialized = true;
  }

  append(input: ExecutionAuditEventInput): ExecutionAuditRecord {
    if (!this.initialized) throw new Error("Audit store must be initialized before append");
    validateInput(input);
    return this.withExclusiveLock(() => {
      try {
        this.loadAndVerify();
      } catch (error) {
        this.initialized = false;
        throw error;
      }
      const unsigned = {
        schemaVersion: 1 as const,
        sequence: this.sequence + 1,
        ...input,
        previousHash: this.previousHash
      };
      const eventHash = hash(unsigned);
      const record: ExecutionAuditRecord = { ...unsigned, eventHash };
      const line = Buffer.from(JSON.stringify(record) + "\n", "utf8");
      if (statSync(this.filePath).size + line.byteLength > this.maxBytes) {
        throw new Error("Audit log capacity reached; refusing to drop or rotate security events");
      }
      const fd = openSync(this.filePath, "a", 0o600);
      try {
        let offset = 0;
        while (offset < line.byteLength) {
          const written = writeSync(fd, line, offset, line.byteLength - offset);
          if (written <= 0) throw new Error("Audit append made no forward progress");
          offset += written;
        }
        fsyncSync(fd);
      } catch (error) {
        this.initialized = false;
        throw error;
      } finally {
        closeSync(fd);
      }
      this.sequence = record.sequence;
      this.previousHash = eventHash;
      return record;
    });
  }

  private loadAndVerify(): void {
    if (!existsSync(this.filePath)) {
      const fd = openSync(this.filePath, "wx", 0o600);
      closeSync(fd);
    }
    const fileInfo = lstatSync(this.filePath);
    if (fileInfo.isSymbolicLink() || !fileInfo.isFile() || fileInfo.size > this.maxBytes) {
      throw new Error("Audit log must be a regular file within the configured size limit");
    }
    chmodSync(this.filePath, 0o600);
    const raw = readFileSync(this.filePath, "utf8");
    let expectedSequence = 1;
    let expectedPreviousHash = ZERO_HASH;
    for (const [index, line] of raw.split("\n").entries()) {
      if (!line) continue;
      let record: ExecutionAuditRecord;
      try {
        record = JSON.parse(line) as ExecutionAuditRecord;
      } catch {
        throw new Error("Audit log contains malformed JSON at line " + (index + 1));
      }
      const { eventHash, ...unsigned } = record;
      const allowedRecordKeys = new Set([...INPUT_KEYS, "schemaVersion", "sequence", "previousHash", "eventHash"]);
      if (Object.keys(record).some(key => !allowedRecordKeys.has(key)) ||
          record.schemaVersion !== 1 || !Number.isSafeInteger(record.sequence) ||
          record.sequence !== expectedSequence || !isDigest(record.previousHash) ||
          record.previousHash !== expectedPreviousHash || !isDigest(eventHash) ||
          hash(unsigned) !== eventHash) {
        throw new Error("Audit hash chain verification failed at line " + (index + 1));
      }
      validateInput({
        type: record.type,
        occurredAt: record.occurredAt,
        requestDigest: record.requestDigest,
        workspaceIdentityDigest: record.workspaceIdentityDigest,
        workspaceSnapshotDigest: record.workspaceSnapshotDigest,
        sourceDigest: record.sourceDigest,
        catalogDigest: record.catalogDigest,
        policyRevision: record.policyRevision,
        adapterId: record.adapterId,
        ...(record.grantId === undefined ? {} : { grantId: record.grantId }),
        ...(record.outcome === undefined ? {} : { outcome: record.outcome })
      });
      expectedSequence += 1;
      expectedPreviousHash = eventHash;
    }
    this.sequence = expectedSequence - 1;
    this.previousHash = expectedPreviousHash;
  }

  private withExclusiveLock<T>(work: () => T): T {
    const lockPath = this.filePath + ".lock";
    let lockFd: number;
    try {
      lockFd = openSync(lockPath, "wx", 0o600);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      const lockInfo = lstatSync(lockPath);
      if (lockInfo.isSymbolicLink() || !lockInfo.isFile()) {
        throw new Error("Audit lock is not a regular file");
      }
      const lockAgeMs = Date.now() - lockInfo.mtimeMs;
      if (lockAgeMs < 30_000) throw new Error("Audit log is busy in another extension host");
      let lockData: { pid?: number } = {};
      try { lockData = JSON.parse(readFileSync(lockPath, "utf8")) as { pid?: number }; } catch { /* stale malformed lock */ }
      if (Number.isSafeInteger(lockData.pid) && lockData.pid! > 0) {
        try {
          process.kill(lockData.pid!, 0);
          throw new Error("Audit log lock owner is still running");
        } catch (probeError) {
          if ((probeError as NodeJS.ErrnoException).code === "EPERM") {
            throw new Error("Audit log lock owner is still running");
          }
          if ((probeError as NodeJS.ErrnoException).code !== "ESRCH") throw probeError;
        }
      }
      unlinkSync(lockPath);
      lockFd = openSync(lockPath, "wx", 0o600);
    }
    try {
      const lockData = Buffer.from(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }));
      writeSync(lockFd, lockData);
      fsyncSync(lockFd);
      return work();
    } finally {
      closeSync(lockFd);
      unlinkSync(lockPath);
    }
  }

  getLastSequence(): number {
    return this.sequence;
  }
}
