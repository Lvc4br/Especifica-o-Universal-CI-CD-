import { promises as fs } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import type { WorkspaceSnapshot, WorkspaceSnapshotManifest } from "./workspaceSnapshot";

export type SnapshotLifecycleState = "prepared" | "approved" | "executing" | "consumed" | "cleaned" | "failed";

export interface SnapshotRegistryBinding {
  workspaceIdentityDigest: string;
  adapterId: string;
  adapterVersion: string;
  catalogDigest: string;
}

export interface SnapshotRegistryReference {
  protocolVersion: "1";
  snapshotId: string;
  manifestDigest: string;
  fileCount: number;
  totalBytes: number;
}

export interface SnapshotRegistryOptions {
  now?: () => number;
  preparedTtlMs?: number;
  maxEntries?: number;
  privateRoot?: string;
}

export interface SnapshotExecutionLease {
  /** Host-only path. Never serialize this value into requests, grants, logs, or receipts. */
  readonly directory: string;
  readonly manifest: WorkspaceSnapshotManifest;
  verify(): Promise<void>;
  finish(): Promise<void>;
  fail(): Promise<void>;
}

interface RegistryEntry {
  snapshot: WorkspaceSnapshot;
  binding: SnapshotRegistryBinding;
  reference: SnapshotRegistryReference;
  state: SnapshotLifecycleState;
  expiresAt: number;
  requestDigest?: string;
  grantId?: string;
}

/**
 * Process-local single-use snapshot lifecycle registry. This is a host-only
 * primitive and is not yet wired to the VS Code approval or Docker path.
 */
export class WorkspaceSnapshotRegistry {
  private readonly entries = new Map<string, RegistryEntry>();
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly privateRoot?: string;

  constructor(options: SnapshotRegistryOptions = {}) {
    this.now = options.now ?? Date.now;
    this.ttlMs = options.preparedTtlMs ?? 60_000;
    this.maxEntries = options.maxEntries ?? 128;
    this.privateRoot = options.privateRoot ? resolve(options.privateRoot) : undefined;
    if (!Number.isSafeInteger(this.ttlMs) || this.ttlMs < 1_000 || this.ttlMs > 300_000) {
      throw new TypeError("Snapshot prepared TTL must be between 1000 and 300000 ms");
    }
    if (!Number.isSafeInteger(this.maxEntries) || this.maxEntries < 1 || this.maxEntries > 4096) {
      throw new TypeError("Snapshot registry capacity must be between 1 and 4096 entries");
    }
  }

  async register(snapshot: WorkspaceSnapshot, binding: SnapshotRegistryBinding): Promise<SnapshotRegistryReference> {
    this.validateBinding(binding);
    await snapshot.verify();
    const manifest = snapshot.manifest;
    if (!manifest || manifest.protocolVersion !== "1" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(manifest.snapshotId) ||
        !/^[a-f0-9]{64}$/.test(manifest.digest) || !Array.isArray(manifest.files) ||
        manifest.files.length < 1 || !Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes < 0) {
      throw new TypeError("Snapshot registry requires a verified V1 snapshot manifest");
    }
    if (this.privateRoot) {
      const [canonicalRoot, canonicalDirectory] = await Promise.all([
        fs.realpath(this.privateRoot),
        fs.realpath(snapshot.directory)
      ]);
      const rel = relative(canonicalRoot, canonicalDirectory);
      if (rel === "" || rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel)) {
        throw new Error("Snapshot directory is outside the registry private root");
      }
    }
    if (this.entries.has(manifest.snapshotId)) throw new Error("Snapshot ID already exists in registry");
    if (this.entries.size >= this.maxEntries) throw new Error("Snapshot registry capacity exceeded");

    const reference = Object.freeze({
      protocolVersion: "1" as const,
      snapshotId: manifest.snapshotId,
      manifestDigest: manifest.digest,
      fileCount: manifest.files.length,
      totalBytes: manifest.totalBytes
    });
    this.entries.set(manifest.snapshotId, {
      snapshot,
      binding: Object.freeze({ ...binding }),
      reference,
      state: "prepared",
      expiresAt: this.now() + this.ttlMs
    });
    return reference;
  }

  approve(snapshotId: string, requestDigest: string, grantId: string): void {
    const entry = this.requireState(snapshotId, "prepared");
    this.assertNotExpired(entry);
    if (!/^[a-f0-9]{64}$/.test(requestDigest) || !grantId || grantId.length > 256) {
      throw new TypeError("Snapshot approval requires a request SHA-256 digest and grant ID");
    }
    entry.requestDigest = requestDigest;
    entry.grantId = grantId;
    entry.state = "approved";
  }

  async acquire(
    snapshotId: string,
    requestDigest: string,
    grantId: string,
    binding: SnapshotRegistryBinding
  ): Promise<SnapshotExecutionLease> {
    const entry = this.requireState(snapshotId, "approved");
    this.assertNotExpired(entry);
    this.validateBinding(binding);
    if (entry.requestDigest !== requestDigest || entry.grantId !== grantId ||
        !sameBinding(entry.binding, binding) ||
        entry.reference.manifestDigest !== entry.snapshot.manifest.digest) {
      entry.state = "failed";
      try {
        await entry.snapshot.cleanup();
        entry.state = "cleaned";
        this.entries.delete(snapshotId);
      } catch {
        entry.state = "failed";
      }
      throw new Error("Snapshot lease does not match the approved request and grant");
    }
    // Transition synchronously before the first await to prevent concurrent leases.
    entry.state = "executing";
    try {
      await entry.snapshot.verify();
    } catch (error) {
      entry.state = "failed";
      try {
        await entry.snapshot.cleanup();
        entry.state = "cleaned";
        this.entries.delete(snapshotId);
      } catch {
        entry.state = "failed";
      }
      throw error;
    }
    let closed = false;
    const close = async (failed: boolean): Promise<void> => {
      if (closed) return;
      closed = true;
      entry.state = failed ? "failed" : "consumed";
      try {
        await entry.snapshot.cleanup();
        entry.state = "cleaned";
        this.entries.delete(snapshotId);
      } catch (error) {
        entry.state = "failed";
        throw error;
      }
    };
    return Object.freeze({
      directory: entry.snapshot.directory,
      manifest: entry.snapshot.manifest,
      verify: async () => {
        if (closed || entry.state !== "executing") throw new Error("Snapshot lease is no longer active");
        await entry.snapshot.verify();
      },
      finish: async () => close(false),
      fail: async () => close(true)
    });
  }

  async cleanupExpired(): Promise<number> {
    const now = this.now();
    let cleaned = 0;
    for (const [snapshotId, entry] of this.entries) {
      if ((entry.state !== "prepared" && entry.state !== "approved") || now < entry.expiresAt) continue;
      entry.state = "failed";
      try {
        await entry.snapshot.cleanup();
        entry.state = "cleaned";
        this.entries.delete(snapshotId);
        cleaned += 1;
      } catch {
        entry.state = "failed";
      }
    }
    return cleaned;
  }

  async cleanupAll(): Promise<{ cleaned: number; failed: number }> {
    let cleaned = 0;
    let failed = 0;
    for (const [snapshotId, entry] of this.entries) {
      if (entry.state === "executing") {
        failed += 1;
        continue;
      }
      entry.state = "failed";
      try {
        await entry.snapshot.cleanup();
        entry.state = "cleaned";
        this.entries.delete(snapshotId);
        cleaned += 1;
      } catch {
        entry.state = "failed";
        failed += 1;
      }
    }
    return { cleaned, failed };
  }

  get size(): number { return this.entries.size; }

  private requireState(snapshotId: string, state: SnapshotLifecycleState): RegistryEntry {
    const entry = this.entries.get(snapshotId);
    if (!entry || entry.state !== state) throw new Error("Snapshot is missing or not in " + state + " state");
    return entry;
  }

  private assertNotExpired(entry: RegistryEntry): void {
    if (this.now() >= entry.expiresAt) throw new Error("Prepared snapshot has expired");
  }

  private validateBinding(binding: SnapshotRegistryBinding): void {
    if (!binding || !/^[a-f0-9]{64}$/.test(binding.workspaceIdentityDigest) ||
        !/^[a-f0-9]{64}$/.test(binding.catalogDigest) ||
        !/^[a-z][a-z0-9-]{1,63}$/.test(binding.adapterId) ||
        typeof binding.adapterVersion !== "string" || !binding.adapterVersion.trim() ||
        binding.adapterVersion.length > 64) {
      throw new TypeError("Snapshot registry binding is invalid");
    }
  }
}

function sameBinding(left: SnapshotRegistryBinding, right: SnapshotRegistryBinding): boolean {
  return left.workspaceIdentityDigest === right.workspaceIdentityDigest &&
    left.adapterId === right.adapterId &&
    left.adapterVersion === right.adapterVersion &&
    left.catalogDigest === right.catalogDigest;
}
