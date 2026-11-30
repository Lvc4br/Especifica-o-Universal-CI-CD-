import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";

export interface WorkspaceSnapshotOptions {
  maxFiles?: number;
  maxBytes?: number;
}

export interface WorkspaceSnapshotManifest {
  digest: string;
  fileCount: number;
  totalBytes: number;
}

const EXCLUDED_DIRECTORIES = new Set([
  ".git", ".hg", ".svn", ".vscode", ".idea", ".cicd",
  "node_modules", "dist", "build", "out", ".next", ".venv",
  "venv", "coverage", ".cache", ".terraform", ".ssh", ".aws",
  ".azure", ".gcloud", "secrets"
]);
const EXCLUDED_FILES = new Set([
  ".npmrc", ".pypirc", ".netrc", ".git-credentials",
  "id_rsa", "id_ed25519", "credentials", "secrets"
]);

function isExcludedFile(name: string): boolean {
  const lower = name.toLowerCase();
  return EXCLUDED_FILES.has(lower) ||
    lower.startsWith(".env") ||
    lower.startsWith("credentials.") ||
    lower.startsWith("secrets.") ||
    lower.startsWith("id_rsa") ||
    lower.startsWith("id_ed25519") ||
    /\.(pem|key|p12|pfx|jks|keystore|tfstate|tfstate\.backup|secret|secrets|token|password)$/i.test(lower);
}

/**
 * Computes a deterministic digest over regular workspace files. Known secret
 * files and generated/dependency directories are excluded. Symlinks and special
 * files are rejected rather than followed into untrusted paths.
 *
 * The future executor must copy files and recompute this digest during the copy,
 * then execute only that immutable copy. This function itself never executes.
 */
export function buildWorkspaceSnapshotManifest(
  workspaceRootPath: string,
  options: WorkspaceSnapshotOptions = {}
): WorkspaceSnapshotManifest {
  if (typeof workspaceRootPath !== "string" || !workspaceRootPath.trim()) {
    throw new TypeError("Workspace root path is required");
  }
  const maxFiles = options.maxFiles ?? 20_000;
  const maxBytes = options.maxBytes ?? 256 * 1024 * 1024;
  if (!Number.isSafeInteger(maxFiles) || maxFiles < 1 || maxFiles > 100_000) {
    throw new TypeError("maxFiles must be between 1 and 100000");
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 2 * 1024 * 1024 * 1024) {
    throw new TypeError("maxBytes must be between 1 byte and 2 GB");
  }

  const root = realpathSync(workspaceRootPath);
  if (!statSync(root).isDirectory()) throw new TypeError("Workspace root must be a directory");
  const entries: Array<{ path: string; size: number; sha256: string }> = [];
  let totalBytes = 0;
  let visitedEntries = 0;

  const visit = (directory: string, depth = 0): void => {
    if (depth > 64) throw new RangeError("Workspace snapshot exceeds the configured directory depth");
    const children = readdirSync(directory, { withFileTypes: true })
      .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const child of children) {
      visitedEntries += 1;
      if (visitedEntries > 100_000) throw new RangeError("Workspace snapshot exceeds the configured entry limit");
      if (child.isDirectory() && EXCLUDED_DIRECTORIES.has(child.name.toLowerCase())) continue;
      if (child.isFile() && isExcludedFile(child.name)) continue;
      const absolute = resolve(directory, child.name);
      const info = lstatSync(absolute);
      if (info.isSymbolicLink()) {
        throw new Error("Workspace snapshot refuses symbolic links: " +
          relative(root, absolute).split(sep).join("/"));
      }
      if (info.isDirectory()) {
        visit(absolute, depth + 1);
        continue;
      }
      if (!info.isFile()) {
        throw new Error("Workspace snapshot refuses special files: " +
          relative(root, absolute).split(sep).join("/"));
      }
      const canonical = realpathSync(absolute);
      const relativePath = relative(root, canonical).split(sep).join("/");
      if (!relativePath || relativePath === ".." || relativePath.startsWith("../")) {
        throw new Error("Workspace snapshot path escaped the canonical root");
      }
      if (entries.length >= maxFiles) throw new RangeError("Workspace snapshot exceeds the configured file limit");
      const fileSize = statSync(canonical).size;
      if (fileSize > maxBytes - totalBytes) {
        throw new RangeError("Workspace snapshot exceeds the configured byte limit");
      }
      const bytes = readFileSync(canonical);
      if (/[\u0000-\u001f\u007f]/.test(relativePath)) {
        throw new Error("Workspace snapshot path contains unsupported control characters");
      }
      totalBytes += bytes.byteLength;
      if (totalBytes > maxBytes) throw new RangeError("Workspace snapshot exceeds the configured byte limit");
      entries.push({
        path: relativePath,
        size: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex")
      });
    }
  };

  visit(root);
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const manifestJson = JSON.stringify(entries);
  const digest = createHash("sha256").update(manifestJson, "utf8").digest("hex");
  return { digest, fileCount: entries.length, totalBytes };
}
