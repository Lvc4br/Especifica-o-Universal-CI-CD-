import { promises as fs } from "node:fs";
import { join } from "node:path";
import { validateAdapterInputDeclaration, type AdapterInputDeclaration } from "@universal-cicd/contracts";

export interface AdapterInputResolution {
  readonly paths: readonly string[];
  readonly totalBytes: number;
  readonly scannedEntries: number;
}
export interface AdapterInputResolutionOptions { maxScannedEntries?: number; }

const DEFAULT_MAX_SCANNED_ENTRIES = 50_000;
const DENIED_SEGMENTS = new Set([
  ".git", ".svn", ".hg", "node_modules", ".venv", "venv", "vendor",
  ".ssh", ".aws", ".azure", ".gcloud", ".kube", ".docker", ".terraform",
  ".npm", ".cache", ".cargo", ".gradle", ".m2", ".bundle", ".composer",
  "dist", "build", "out"
]);
const DENIED_EXTENSIONS = new Set([
  ".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".crt", ".cer",
  ".der", ".p7b", ".p7c", ".p8"
]);

/**
 * Host-side selector only. The result must still be copied into a verified
 * snapshot and bound to the approval grant before any execution is possible.
 */
export async function resolveAdapterInputPaths(
  workspaceRoot: string,
  declaration: AdapterInputDeclaration,
  options: AdapterInputResolutionOptions = {}
): Promise<AdapterInputResolution> {
  const validation = validateAdapterInputDeclaration(declaration);
  if (!validation.valid) throw new TypeError("Invalid adapter input declaration: " +
    validation.issues.map(issue => issue.code + "@" + issue.path).join(", "));
  const maxScannedEntries = options.maxScannedEntries ?? DEFAULT_MAX_SCANNED_ENTRIES;
  if (!Number.isSafeInteger(maxScannedEntries) || maxScannedEntries < 1 || maxScannedEntries > 250_000) {
    throw new TypeError("Workspace scan limit must be between 1 and 250000 entries");
  }
  const root = await fs.realpath(workspaceRoot);
  if (!(await fs.stat(root)).isDirectory()) throw new TypeError("Adapter input root must be a directory");

  const candidates: Array<{ path: string; size: number }> = [];
  let scannedEntries = 0;
  const visit = async (directory: string, prefix: string): Promise<void> => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((left, right) => comparePaths(left.name, right.name));
    for (const entry of entries) {
      scannedEntries += 1;
      if (scannedEntries > maxScannedEntries) throw new Error("Adapter input workspace scan limit exceeded");
      const relativePath = prefix ? prefix + "/" + entry.name : entry.name;
      const absolutePath = join(directory, entry.name);
      const info = await fs.lstat(absolutePath);
      if (info.isSymbolicLink()) throw new Error("Adapter input discovery rejects symbolic links: " + relativePath);
      if (isDeniedPath(relativePath)) continue;
      if (entry.isDirectory()) {
        if (!info.isDirectory()) throw new Error("Workspace entry changed during adapter input discovery");
        await visit(absolutePath, relativePath);
      } else if (entry.isFile()) {
        if (!info.isFile()) throw new Error("Workspace entry changed during adapter input discovery");
        candidates.push({ path: relativePath, size: info.size });
      } else {
        throw new Error("Adapter input discovery rejects special filesystem entries: " + relativePath);
      }
    }
  };
  await visit(root, "");

  const includes = declaration.include.map(compileGlob);
  const excludes = (declaration.exclude ?? []).map(compileGlob);
  const selected = candidates.filter(candidate =>
    includes.some(matches => matches(candidate.path)) &&
    !excludes.some(matches => matches(candidate.path)) &&
    !isDeniedPath(candidate.path)
  ).sort((left, right) => comparePaths(left.path, right.path));
  if (selected.length === 0) throw new Error("Adapter input patterns selected no eligible workspace files");
  if (selected.length > declaration.maxFiles) throw new Error("Adapter input file-count limit exceeded");

  const folded = new Set<string>();
  let totalBytes = 0;
  for (const candidate of selected) {
    const key = candidate.path.toLowerCase();
    if (folded.has(key)) throw new Error("Adapter input paths contain a case-insensitive collision");
    folded.add(key);
    if (!Number.isSafeInteger(candidate.size) || candidate.size < 0 || candidate.size > declaration.maxFileBytes) {
      throw new Error("Adapter input per-file size limit exceeded: " + candidate.path);
    }
    totalBytes += candidate.size;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > declaration.maxTotalBytes) {
      throw new Error("Adapter input aggregate size limit exceeded");
    }
  }
  for (const requiredPattern of declaration.required ?? []) {
    const matches = compileGlob(requiredPattern);
    if (!selected.some(candidate => matches(candidate.path))) {
      throw new Error("Required adapter input pattern did not select an eligible file: " + requiredPattern);
    }
  }
  return Object.freeze({
    paths: Object.freeze(selected.map(candidate => candidate.path)),
    totalBytes,
    scannedEntries
  });
}

function compileGlob(pattern: string): (path: string) => boolean {
  // Translate the bounded declaration grammar into a path-aware regular
  // expression. A **/ prefix may match zero directories (e.g. src/**/*.ts
  // matches both src/file.ts and src/nested/file.ts).
  let expression = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === "*") {
      if (pattern[index + 1] === "*") {
        index += 1;
        if (pattern[index + 1] === "/") {
          index += 1;
          expression += "(?:.*/)?";
        } else {
          expression += ".*";
        }
      } else {
        expression += "[^/]*";
      }
    } else if (character === "?") {
      expression += "[^/]";
    } else {
      expression += character.replace(/[.\\+^$(){}|\[\]]/g, "\\$&");
    }
  }
  const matcher = new RegExp(expression + "$");
  return path => matcher.test(path);
}

function matchSegment(pattern: string, value: string): boolean {
  let expression = "^";
  for (const character of pattern) {
    if (character === "*") expression += ".*";
    else if (character === "?") expression += ".";
    else expression += character === "." ? "\\." : character;
  }
  return new RegExp(expression + "$").test(value);
}

function isDeniedPath(path: string): boolean {
  const segments = path.toLowerCase().split("/");
  if (segments.some(segment => DENIED_SEGMENTS.has(segment) ||
    segment === ".env" || segment.startsWith(".env.") ||
    [".npmrc", ".pypirc", ".netrc", ".git-credentials", ".gitconfig",
      ".yarnrc", ".yarnrc.yml", ".dockerconfigjson", "terraform.tfstate",
      "terraform.tfstate.backup", "credentials", "secrets", "secret", "id_rsa", "id_ed25519"].includes(segment))) return true;
  return segments.some(segment => DENIED_EXTENSIONS.has(extensionOf(segment)));
}
function extensionOf(value: string): string {
  const index = value.lastIndexOf(".");
  return index <= 0 ? "" : value.slice(index);
}
function comparePaths(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
