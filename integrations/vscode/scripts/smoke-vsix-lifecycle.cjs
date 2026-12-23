#!/usr/bin/env node
"use strict";

const { spawnSync } = require("node:child_process");
const { existsSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { basename, resolve } = require("node:path");

function fail(message) {
  console.error(`VSIX lifecycle smoke test failed: ${message}`);
  process.exitCode = 1;
}

function run(executable, args, label) {
  console.log(`\\n> ${basename(executable)} ${args.join(" ")}`);
  const result = spawnSync(executable, args, {
    encoding: "utf8",
    timeout: 180_000,
    windowsHide: true,
    env: { ...process.env, CI: "1" }
  });
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${label} exited with status ${result.status}`);
  }
  return result.stdout || "";
}

function main() {
  const [vsixArg, codeArg] = process.argv.slice(2);
  if (!vsixArg || !codeArg) {
    throw new Error("Usage: node smoke-vsix-lifecycle.cjs <extension.vsix> <vscode-code-executable>");
  }

  const vsix = resolve(vsixArg);
  const code = resolve(codeArg);
  if (!existsSync(vsix)) throw new Error(`VSIX not found: ${vsix}`);
  if (!existsSync(code)) throw new Error(`VS Code executable not found: ${code}`);

  const profile = mkdtempSync(resolve(tmpdir(), "universal-cicd-vsix-smoke-"));
  const userData = resolve(profile, "user-data");
  const extensions = resolve(profile, "extensions");
  const extensionId = "lvc4br.universal-cicd-vscode";
  const common = [
    "--no-sandbox",
    "--disable-gpu",
    "--disable-extensions",
    "--user-data-dir", userData,
    "--extensions-dir", extensions
  ];

  try {
    // A standalone --version invocation can start the Electron application
    // without terminating in some hosted Linux environments. The lifecycle
    // commands below are the meaningful CLI contract, and each has a hard
    // process timeout enforced by spawnSync.
    run(code, [...common, "--install-extension", vsix, "--force"], "clean VSIX installation");
    const installed = run(code, [...common, "--list-extensions", "--show-versions"], "installed extension listing");
    if (!installed.toLowerCase().includes(`${extensionId}@0.9.2`)) {
      throw new Error(`Expected ${extensionId}@0.9.2 in isolated extension directory; got: ${installed.trim()}`);
    }
    console.log("PASS: extension installed and exact publisher/name/version reported.");

    run(code, [...common, "--uninstall-extension", extensionId], "VSIX uninstall");
    const afterUninstall = run(code, [...common, "--list-extensions", "--show-versions"], "post-uninstall listing");
    if (afterUninstall.toLowerCase().includes(extensionId)) {
      throw new Error(`Extension remains installed after uninstall: ${afterUninstall.trim()}`);
    }
    console.log("PASS: extension removed from isolated extension directory.");

    run(code, [...common, "--install-extension", vsix, "--force"], "VSIX reinstall");
    const reinstalled = run(code, [...common, "--list-extensions", "--show-versions"], "post-reinstall listing");
    if (!reinstalled.toLowerCase().includes(`${extensionId}@0.9.2`)) {
      throw new Error(`Expected ${extensionId}@0.9.2 after reinstall; got: ${reinstalled.trim()}`);
    }
    console.log("PASS: extension reinstalled successfully.");
    console.log("PASS: lifecycle smoke completed in isolated user-data and extensions directories.");
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
