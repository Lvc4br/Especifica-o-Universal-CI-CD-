#!/usr/bin/env node
import { cp, lstat, mkdir, readFile, realpath, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const app = path.join(root, "integrations", "github-app");
const contracts = path.join(root, "shared", "contracts");

function outputArg(args) {
  const index = args.indexOf("--output");
  if (index < 0 || !args[index + 1]) throw new Error("Usage: node scripts/package-github-app-runtime.mjs --output <empty-directory>");
  return path.resolve(args[index + 1]);
}

async function assertOutputOutsideRepository(output) {
  const repository = await realpath(root);
  let existing = output;
  const missing = [];
  let outputStat;

  while (true) {
    try {
      outputStat = await lstat(existing);
      break;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw new Error("Unable to resolve runtime output path");
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }

  if (outputStat.isSymbolicLink()) {
    throw new Error("Runtime output must not be a symbolic link");
  }

  const resolved = path.resolve(await realpath(existing), ...missing);
  const relative = path.relative(repository, resolved);
  if (relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))) {
    throw new Error("Runtime output must resolve outside the source repository");
  }
}

async function requireEmptyOrMissing(directory) {
  try {
    if ((await readdir(directory)).length !== 0) throw new Error("Output directory must be empty");
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const output = outputArg(args);
  const unknownArgs = args.filter((arg, index) => arg !== "--lockfile" && arg !== "--output" && args[index - 1] !== "--output");
  if (unknownArgs.length) throw new Error("Unknown argument: " + unknownArgs[0]);
  const generateLockfile = args.includes("--lockfile");
  await assertOutputOutsideRepository(output);
  await requireEmptyOrMissing(output);

  const appDist = path.join(app, "dist");
  const contractsDist = path.join(contracts, "dist");
  const migrations = path.join(app, "migrations");
  for (const directory of [appDist, contractsDist, migrations]) {
    if ((await readdir(directory)).length === 0) throw new Error("Required build input is empty: " + directory);
  }

  const migrationFiles = (await readdir(migrations)).filter(name => name.endsWith(".sql")).sort();
  if (!migrationFiles.length || migrationFiles.some((name, i) =>
    !new RegExp("^" + String(i + 1).padStart(3, "0") + "_[a-z0-9_-]+\\.sql$").test(name)
  )) throw new Error("Source migrations must be a contiguous NNN_name.sql sequence");

  const appManifest = JSON.parse(await readFile(path.join(app, "package.json"), "utf8"));
  const contractManifest = JSON.parse(await readFile(path.join(contracts, "package.json"), "utf8"));
  if (appManifest.dependencies?.["@universal-cicd/contracts"] !== contractManifest.version) {
    throw new Error("GitHub App and shared contracts versions do not match");
  }

  const appTarget = path.join(output, "packages", "github-app");
  const contractTarget = path.join(output, "packages", "contracts");
  await mkdir(appTarget, { recursive: true });
  await mkdir(contractTarget, { recursive: true });
  await cp(appDist, path.join(appTarget, "dist"), { recursive: true });
  await cp(contractsDist, path.join(contractTarget, "dist"), { recursive: true });
  await cp(migrations, path.join(appTarget, "migrations"), { recursive: true });
  for (const name of ["README.md", "HOSTED_DEPLOYMENT.md"]) {
    await cp(path.join(app, name), path.join(appTarget, name));
  }

  const runtimeApp = {
    name: appManifest.name, version: appManifest.version, private: true,
    description: appManifest.description, license: appManifest.license,
    type: appManifest.type, main: appManifest.main, types: appManifest.types,
    engines: appManifest.engines, dependencies: appManifest.dependencies,
    peerDependencies: appManifest.peerDependencies,
    peerDependenciesMeta: appManifest.peerDependenciesMeta
  };
  const runtimeContracts = {
    name: contractManifest.name, version: contractManifest.version, private: true,
    type: contractManifest.type, main: contractManifest.main, types: contractManifest.types
  };
  await writeFile(path.join(appTarget, "package.json"), JSON.stringify(runtimeApp, null, 2) + "\n");
  await writeFile(path.join(contractTarget, "package.json"), JSON.stringify(runtimeContracts, null, 2) + "\n");
  await writeFile(path.join(output, "package.json"), JSON.stringify({
    name: "universal-cicd-github-app-runtime", version: appManifest.version,
    private: true, engines: appManifest.engines,
    workspaces: ["packages/contracts", "packages/github-app"]
  }, null, 2) + "\n");
  await writeFile(path.join(output, "README.md"), [
    "# Universal CI/CD GitHub App runtime package", "",
    "Staged npm workspace containing the compiled GitHub App, reviewed PostgreSQL migrations, and private shared contracts.",
    "",
    "For a reproducible install, stage with --lockfile and run npm ci --omit=dev from this directory. Without --lockfile, run npm install --omit=dev to resolve production dependencies.",
    "The deployment host must provide the PostgreSQL driver (pg), secrets, Probot configuration, and any optional sandbox provider.",
    "",
    "The optional --lockfile flag asks npm to resolve production dependencies and write package-lock.json during staging. This tool does not install dependencies, publish a package, build a container, or deploy a service."
  ].join("\n") + "\n");

  if (generateLockfile) {
    const { spawnSync } = await import("node:child_process");
    const result = spawnSync("npm", [
      "install", "--package-lock-only", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"
    ], { cwd: output, encoding: "utf8", timeout: 180_000, windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error("Unable to generate runtime package-lock.json: " + (result.stderr || result.stdout || "npm exited unsuccessfully"));
    }
    const lockfile = JSON.parse(await readFile(path.join(output, "package-lock.json"), "utf8"));
    if (lockfile.lockfileVersion < 2 || !lockfile.packages?.["packages/github-app"] || !lockfile.packages?.["packages/contracts"]) {
      throw new Error("Generated runtime package-lock.json is incomplete");
    }
  }

  process.stdout.write("Staged GitHub App runtime at " + output + "\n");
}

main().catch(error => {
  process.stderr.write((error instanceof Error ? error.message : "Runtime staging failed") + "\n");
  process.exitCode = 1;
});
