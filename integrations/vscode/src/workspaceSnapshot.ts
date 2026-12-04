
import { resolveAdapterInputPaths } from "./adapterInputResolver";
import type { AdapterInputDeclaration } from "@universal-cicd/contracts";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { promises as fs } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";

export interface WorkspaceSnapshotEntry {
  path: string;
  size: number;
  sha256: string;
}

export interface WorkspaceSnapshotManifest {
  protocolVersion: "1";
  snapshotId: string;
  files: readonly WorkspaceSnapshotEntry[];
  totalBytes: number;
  digest: string;
}

export interface WorkspaceSnapshot {
  readonly directory: string;
  readonly manifest: WorkspaceSnapshotManifest;
  verify(): Promise<void>;
  cleanup(): Promise<void>;
}

export interface WorkspaceSnapshotOptions {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
  tempRoot?: string;
}

const DEFAULT_MAX_FILES = 2_000;
const DEFAULT_MAX_FILE_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const SENSITIVE_SEGMENTS = new Set([
  ".env", ".env.local", ".env.development", ".env.production", ".env.test",
  ".npmrc", ".pypirc", ".netrc", ".git-credentials", ".gitconfig", ".yarnrc", ".yarnrc.yml",
  ".bundle", ".composer", ".dockerconfigjson", "id_rsa", "id_ed25519",
  "credentials", "secrets", "secret", ".ssh", ".aws", ".azure", ".gcloud",
  ".kube", ".docker", ".terraform", "terraform.tfstate", "terraform.tfstate.backup",
  ".git", ".svn", ".hg", "node_modules", ".venv", "venv", "vendor", "dist", "build", "out",
  ".npm", ".cache", ".cargo", ".gradle", ".m2"
]);
const SENSITIVE_EXTENSIONS = new Set([
  ".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".crt", ".cer", ".der", ".p7b", ".p7c", ".p8"
]);

export async function createWorkspaceSnapshot(
  workspaceRoot: string,
  requestedPaths: readonly string[],
  options: WorkspaceSnapshotOptions = {}
): Promise<WorkspaceSnapshot> {
  if (!Array.isArray(requestedPaths) || requestedPaths.length === 0) {
    throw new TypeError("An explicit, non-empty workspace input manifest is required");
  }
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES;
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 ||
      !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1 ||
      !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1) {
    throw new TypeError("Workspace snapshot limits must be positive safe integers");
  }
  if (requestedPaths.length > maxFiles) throw new Error("Workspace snapshot file-count limit exceeded");

  const root = await fs.realpath(workspaceRoot);
  const rootInfo = await fs.stat(root);
  if (!rootInfo.isDirectory()) throw new TypeError("Workspace snapshot root must be a directory");

  const normalized = requestedPaths.map(normalizeRelativePath);
  const exactPaths = new Set(normalized);
  const foldedPaths = new Set(normalized.map(value => value.toLowerCase()));
  if (exactPaths.size !== normalized.length || foldedPaths.size !== normalized.length) {
    throw new Error("Workspace snapshot manifest contains duplicate or case-colliding paths");
  }
  normalized.sort(comparePaths);

  const snapshotId = randomUUID();
  const tempRoot = options.tempRoot ?? tmpdir();
  const directory = await fs.mkdtemp(join(tempRoot, "uci-snapshot-"));
  const entries: WorkspaceSnapshotEntry[] = [];
  let totalBytes = 0;
  let succeeded = false;

  try {
    await fs.chmod(directory, 0o700);
    for (const relativePath of normalized) {
      assertNotSensitive(relativePath);
      const sourcePath = resolve(root, ...relativePath.split("/"));
      const pathFromRoot = relative(root, sourcePath);
      if (pathFromRoot === ".." || pathFromRoot.startsWith(".." + sep) || isAbsolute(pathFromRoot)) {
        throw new Error("Workspace snapshot path escapes the canonical workspace");
      }
      await assertNoSymlinkParents(root, sourcePath);
      const before = await fs.lstat(sourcePath);
      if (!before.isFile() || before.isSymbolicLink()) {
        throw new Error("Workspace snapshot accepts regular files only: " + relativePath);
      }
      if (before.nlink > 1) {
        throw new Error("Workspace snapshot rejects hard-linked inputs: " + relativePath);
      }
      if (before.size > maxFileBytes) throw new Error("Workspace snapshot per-file size limit exceeded");
      totalBytes += before.size;
      if (!Number.isSafeInteger(totalBytes) || totalBytes > maxTotalBytes) {
        throw new Error("Workspace snapshot aggregate size limit exceeded");
      }

      const flags = constants.O_RDONLY | NO_FOLLOW;
      const handle = await fs.open(sourcePath, flags);
      let bytes: Buffer;
      try {
        const opened = await handle.stat();
        if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino ||
            opened.size !== before.size || opened.mtimeMs !== before.mtimeMs ||
            opened.ctimeMs !== before.ctimeMs) {
          throw new Error("Workspace file changed while opening snapshot input: " + relativePath);
        }
        bytes = await handle.readFile();
        const after = await handle.stat();
        if (after.dev !== opened.dev || after.ino !== opened.ino ||
            after.size !== opened.size || after.mtimeMs !== opened.mtimeMs ||
            after.ctimeMs !== opened.ctimeMs || bytes.length !== opened.size) {
          throw new Error("Workspace file changed while reading snapshot input: " + relativePath);
        }
      } finally {
        await handle.close();
      }

      assertNoDetectedSecrets(relativePath, bytes);
      const destination = resolve(directory, ...relativePath.split("/"));
      await fs.mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      const output = await fs.open(destination, "wx", 0o400);
      try {
        await output.writeFile(bytes);
        await output.sync();
      } finally {
        await output.close();
      }
      await fs.chmod(destination, 0o400);
      entries.push({
        path: relativePath,
        size: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex")
      });
    }

    const canonical = JSON.stringify({
      protocolVersion: "1",
      snapshotId,
      files: entries,
      totalBytes
    });
    const manifest: WorkspaceSnapshotManifest = Object.freeze({
      protocolVersion: "1",
      snapshotId,
      files: Object.freeze(entries.map(entry => Object.freeze({ ...entry }))),
      totalBytes,
      digest: createHash("sha256").update(canonical).digest("hex")
    });
    await makeTreeReadOnly(directory);
    const snapshot: WorkspaceSnapshot = Object.freeze({
      directory,
      manifest,
      verify: async () => verifyWorkspaceSnapshot(directory, manifest),
      cleanup: async () => {
        try {
          await fs.lstat(directory);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
          throw error;
        }
        await makeTreeWritableForCleanup(directory);
        await fs.rm(directory, { recursive: true, force: false, maxRetries: 3, retryDelay: 100 });
      }
    });
    succeeded = true;
    return snapshot;
  } finally {
    if (!succeeded) {
      await makeTreeWritableForCleanup(directory).catch(() => undefined);
      await fs.rm(directory, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/**
 * Resolves a catalog-declared input set and materializes only those files into
 * the immutable host-side snapshot. This does not authorize execution; callers
 * must bind the returned manifest digest to a versioned approval grant.
 */
export async function createAdapterWorkspaceSnapshot(
  workspaceRoot: string,
  declaration: AdapterInputDeclaration,
  options: WorkspaceSnapshotOptions & { maxScannedEntries?: number } = {}
): Promise<WorkspaceSnapshot> {
  const resolution = await resolveAdapterInputPaths(workspaceRoot, declaration, {
    maxScannedEntries: options.maxScannedEntries
  });
  return createWorkspaceSnapshot(workspaceRoot, resolution.paths, {
    maxFiles: declaration.maxFiles,
    maxFileBytes: declaration.maxFileBytes,
    maxTotalBytes: declaration.maxTotalBytes,
    tempRoot: options.tempRoot
  });
}

export async function verifyWorkspaceSnapshot(
  directory: string,
  manifest: WorkspaceSnapshotManifest
): Promise<void> {
  if (!manifest || manifest.protocolVersion !== "1" ||
      typeof manifest.snapshotId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(manifest.snapshotId) ||
      !Array.isArray(manifest.files) || manifest.files.length < 1 ||
      manifest.files.length > DEFAULT_MAX_FILES ||
      !Number.isSafeInteger(manifest.totalBytes) || manifest.totalBytes < 0 ||
      !/^[a-f0-9]{64}$/.test(manifest.digest)) {
    throw new TypeError("Workspace snapshot manifest is invalid");
  }
  const rootInfo = await fs.lstat(directory);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
    throw new Error("Workspace snapshot root is not a regular directory");
  }
  if (process.platform !== "win32" && (rootInfo.mode & 0o777) !== 0o500) {
    throw new Error("Workspace snapshot root permissions changed");
  }
  let totalBytes = 0;
  const canonicalEntries: WorkspaceSnapshotEntry[] = [];
  const seenPaths = new Set<string>();
  const seenFoldedPaths = new Set<string>();
  let previousPath: string | undefined;
  for (const entry of manifest.files) {
    if (!entry || !Number.isSafeInteger(entry.size) || entry.size < 0 ||
        entry.size > DEFAULT_MAX_FILE_BYTES ||
        typeof entry.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(entry.sha256)) {
      throw new TypeError("Workspace snapshot manifest entry is invalid");
    }
    const relativePath = normalizeRelativePath(entry.path);
    assertNotSensitive(relativePath);
    const foldedPath = relativePath.toLowerCase();
    if (seenPaths.has(relativePath) || seenFoldedPaths.has(foldedPath) ||
        (previousPath !== undefined && comparePaths(previousPath, relativePath) >= 0)) {
      throw new TypeError("Workspace snapshot manifest paths must be unique and bytewise sorted");
    }
    seenPaths.add(relativePath);
    seenFoldedPaths.add(foldedPath);
    previousPath = relativePath;
    totalBytes += entry.size;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > DEFAULT_MAX_TOTAL_BYTES) {
      throw new TypeError("Workspace snapshot manifest exceeds aggregate size limit");
    }
    const target = resolve(directory, ...relativePath.split("/"));
    const pathFromRoot = relative(directory, target);
    if (pathFromRoot === ".." || pathFromRoot.startsWith(".." + sep) || isAbsolute(pathFromRoot)) {
      throw new Error("Snapshot manifest path escapes snapshot root");
    }
    await assertNoSymlinkParents(directory, target);
    const info = await fs.lstat(target);
    if (!info.isFile() || info.isSymbolicLink() || info.nlink > 1 || info.size !== entry.size) {
      throw new Error("Workspace snapshot file metadata changed or contains a hard link: " + relativePath);
    }
    if (process.platform !== "win32" && (info.mode & 0o777) !== 0o400) {
      throw new Error("Workspace snapshot file permissions changed: " + relativePath);
    }
    const bytes = await fs.readFile(target);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== entry.sha256) throw new Error("Workspace snapshot digest mismatch: " + relativePath);
    canonicalEntries.push({ path: relativePath, size: bytes.length, sha256: digest });
  }
  if (totalBytes !== manifest.totalBytes) throw new Error("Workspace snapshot aggregate size mismatch");
  const actualTree = await listSnapshotTree(directory);
  const expectedPaths = canonicalEntries.map(entry => entry.path).sort(comparePaths);
  const expectedDirectories = [...new Set(canonicalEntries.flatMap(entry => {
    const segments = entry.path.split("/");
    return segments.slice(1).map((_, index) => segments.slice(0, index + 1).join("/"));
  }))].sort(comparePaths);
  if (JSON.stringify(actualTree.files) !== JSON.stringify(expectedPaths) ||
      JSON.stringify(actualTree.directories) !== JSON.stringify(expectedDirectories)) {
    throw new Error("Workspace snapshot contains unexpected or missing files or directories");
  }
  const canonical = JSON.stringify({
    protocolVersion: "1",
    snapshotId: manifest.snapshotId,
    files: canonicalEntries,
    totalBytes
  });
  if (createHash("sha256").update(canonical).digest("hex") !== manifest.digest) {
    throw new Error("Workspace snapshot manifest digest mismatch");
  }
}

function normalizeRelativePath(value: string): string {
  if (typeof value !== "string" || !value || value.length > 2048 ||
      value !== value.normalize("NFC") || value.includes("\\") || value.includes("\0") ||
      value.includes(":") || /[\x00-\x1f\x7f]/.test(value) ||
      isAbsolute(value) || /^[A-Za-z]:/.test(value) || value.startsWith("//")) {
    throw new TypeError("Workspace snapshot paths must be safe relative POSIX paths");
  }
  const segments = value.split("/");
  if (segments.some(segment => {
    const deviceName = segment.split(".")[0];
    return !segment || segment === "." || segment === ".." ||
      /[. ]$/.test(segment) || /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(deviceName);
  })) {
    throw new TypeError("Workspace snapshot path contains an unsafe or platform-reserved segment");
  }
  return segments.join("/");
}

async function assertNoSymlinkParents(root: string, target: string): Promise<void> {
  const relativePath = relative(root, target);
  const segments = relativePath.split(sep);
  let current = root;
  for (let index = 0; index < segments.length; index += 1) {
    current = join(current, segments[index]);
    const info = await fs.lstat(current);
    if (info.isSymbolicLink()) throw new Error("Workspace snapshot rejects symbolic links");
    if (index < segments.length - 1 && !info.isDirectory()) {
      throw new Error("Workspace snapshot parent is not a directory");
    }
  }
}

function assertNotSensitive(relativePath: string): void {
  const segments = relativePath.toLowerCase().split("/");
  for (const segment of segments) {
    if (SENSITIVE_SEGMENTS.has(segment) || segment.startsWith(".env.")) {
      throw new Error("Workspace snapshot rejects known sensitive path: " + basename(relativePath));
    }
    const extension = segment.slice(segment.lastIndexOf("."));
    if (SENSITIVE_EXTENSIONS.has(extension)) {
      throw new Error("Workspace snapshot rejects private-key or certificate files");
    }
  }
}

function assertNoDetectedSecrets(relativePath: string, bytes: Buffer): void {
  if (bytes.includes(0)) {
    throw new Error("Workspace snapshot rejects binary inputs until an adapter declares binary-safe handling: " + basename(relativePath));
  }
  const text = bytes.toString("utf8");
  if (Buffer.from(text, "utf8").compare(bytes) !== 0) {
    throw new Error("Workspace snapshot rejects non-UTF-8 text inputs");
  }
  const patterns = [
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
    /\b(?:api[_-]?key|access[_-]?(?:token|key)|secret[_-]?access[_-]?key|aws_secret_access_key|private[_-]?key|client[_-]?secret|password)\s*[:=]\s*["']?[^\s"'#]{8,}/i,
    /\bAKIA[0-9A-Z]{16}\b/,
    /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
    /\bAIza[0-9A-Za-z_-]{30,}\b/,
    /\bsk-[A-Za-z0-9_-]{20,}\b/,
    /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/
  ];
  if (patterns.some(pattern => pattern.test(text))) {
    throw new Error("Workspace snapshot content scanner detected a possible secret: " + basename(relativePath));
  }
}

async function listSnapshotTree(root: string): Promise<{ files: string[]; directories: string[] }> {
  const files: string[] = [];
  const directories: string[] = [];
  const visit = async (directory: string, prefix: string): Promise<void> => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isSymbolicLink()) throw new Error("Workspace snapshot contains a symbolic link");
      const relativePath = prefix ? prefix + "/" + entry.name : entry.name;
      const absolutePath = join(directory, entry.name);
      if (entry.isDirectory()) {
        const info = await fs.lstat(absolutePath);
        if (process.platform !== "win32" && (info.mode & 0o777) !== 0o500) {
          throw new Error("Workspace snapshot directory permissions changed: " + relativePath);
        }
        directories.push(relativePath);
        await visit(absolutePath, relativePath);
      } else if (entry.isFile()) {
        files.push(relativePath);
      } else {
        throw new Error("Workspace snapshot contains a non-regular filesystem entry");
      }
    }
  };
  await visit(root, "");
  return {
    files: files.sort(comparePaths),
    directories: directories.sort(comparePaths)
  };
}

async function makeTreeWritableForCleanup(root: string): Promise<void> {
  const visit = async (directory: string): Promise<void> => {
    await fs.chmod(directory, 0o700).catch(() => undefined);
    const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const target = join(directory, entry.name);
      if (entry.isDirectory() && !entry.isSymbolicLink()) await visit(target);
      else if (entry.isFile()) await fs.chmod(target, 0o600).catch(() => undefined);
    }
  };
  await visit(root);
}

async function makeTreeReadOnly(root: string): Promise<void> {
  const visit = async (directory: string): Promise<void> => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const target = join(directory, entry.name);
      if (entry.isSymbolicLink()) throw new Error("Workspace snapshot unexpectedly contains a symbolic link");
      if (entry.isDirectory()) {
        await visit(target);
        await fs.chmod(target, 0o500);
      } else if (entry.isFile()) {
        await fs.chmod(target, 0o400);
      } else {
        throw new Error("Workspace snapshot contains a non-regular filesystem entry");
      }
    }
  };
  await visit(root);
  await fs.chmod(root, 0o500);
}

function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
