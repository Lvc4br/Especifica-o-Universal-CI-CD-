#!/usr/bin/env node
"use strict";

const { spawn } = require("node:child_process");
const { existsSync, mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { basename, resolve } = require("node:path");

const TIMEOUT_MS = 90_000;
const extensionId = "lvc4br.universal-cicd-vscode";
const expectedVersion = "0.9.2";
const previousVersion = "0.9.1";

function fail(message) {
  console.error(`VSIX lifecycle smoke test failed: ${message}`);
  process.exitCode = 1;
}

function installedManifest(extensionsDir, version = expectedVersion) {
  const manifestPath = resolve(extensionsDir, `${extensionId}-${version}`, "package.json");
  if (!existsSync(manifestPath)) return null;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (typeof manifest.publisher !== "string" || manifest.publisher.toLowerCase() !== "lvc4br" || manifest.name !== "universal-cicd-vscode" || manifest.version !== version) {
      throw new Error(`Unexpected extension manifest at ${manifestPath}`);
    }
    return manifest;
  } catch (error) {
    throw new Error(`Installed extension manifest is invalid: ${error.message}`);
  }
}

function isInstalled(extensionsDir, version = expectedVersion) {
  return installedManifest(extensionsDir, version) !== null;
}

function killProcessTree(child) {
  if (!child.pid) return null;
  try {
    if (process.platform !== "win32") process.kill(-child.pid, "SIGTERM");
    else child.kill("SIGTERM");
  } catch {}
  const forceTimer = setTimeout(() => {
    try {
      if (process.platform !== "win32") process.kill(-child.pid, "SIGKILL");
      else child.kill("SIGKILL");
    } catch {}
  }, 5_000);
  forceTimer.unref();
  return forceTimer;
}

function runCli(executable, args, label, postcondition) {
  return new Promise((resolvePromise, rejectPromise) => {
    console.log(`\\n> ${basename(executable)} ${args.join(" ")}`);
    const child = spawn(executable, args, {
      env: { ...process.env, CI: "1", ELECTRON_DISABLE_GPU: "1" },
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let forceKillTimer = null;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", chunk => { stdout += chunk; process.stdout.write(chunk); });
    child.stderr.on("data", chunk => { stderr += chunk; process.stderr.write(chunk); });
    child.on("error", error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rejectPromise(error);
    });

    const timer = setTimeout(() => {
      timedOut = true;
      console.warn(`\\nCLI process exceeded ${TIMEOUT_MS}ms; terminating its process group and validating the filesystem postcondition.`);
      forceKillTimer = killProcessTree(child);
    }, TIMEOUT_MS);

    child.on("close", code => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (code === 0) {
        resolvePromise({ stdout, stderr, timedOut: false });
        return;
      }
      if (timedOut && postcondition()) {
        console.warn(`CLI did not exit cleanly, but the requested lifecycle state is present and validated: ${label}.`);
        resolvePromise({ stdout, stderr, timedOut: true });
        return;
      }
      rejectPromise(new Error(`${label} exited with code ${code}; timeout=${timedOut}; postcondition=${postcondition()}`));
    });
  });
}

function parseInventory(stdout) {
  return stdout
    .split(/\r?\n/)
    .map(line => line.trim().toLowerCase())
    .filter(Boolean);
}

async function readInventory(code, common) {
  const result = await runCli(code, [...common, "--list-extensions", "--show-versions"], "verify VS Code extension inventory", () => true);
  return parseInventory(result.stdout);
}

async function main() {
  const args = process.argv.slice(2);
  let previousVsixArg = null;
  let vsixArg;
  let codeArg;
  if (args.length === 2) {
    [vsixArg, codeArg] = args;
  } else if (args.length === 3) {
    [previousVsixArg, vsixArg, codeArg] = args;
  } else {
    throw new Error("Usage: node smoke-vsix-lifecycle.cjs [<previous-version.vsix>] <extension.vsix> <vscode-code-executable>");
  }

  const previousVsix = previousVsixArg ? resolve(previousVsixArg) : null;
  const vsix = resolve(vsixArg);
  const code = resolve(codeArg);
  if (previousVsix && !existsSync(previousVsix)) throw new Error(`Previous-version VSIX not found: ${previousVsix}`);
  if (!existsSync(vsix)) throw new Error(`VSIX not found: ${vsix}`);
  if (!existsSync(code)) throw new Error(`VS Code executable not found: ${code}`);

  const profile = mkdtempSync(resolve(tmpdir(), "universal-cicd-vsix-smoke-"));
  const userData = resolve(profile, "user-data");
  const extensions = resolve(profile, "extensions");
  const common = [
    "--no-sandbox",
    "--disable-gpu",
    "--disable-extensions",
    "--disable-updates",
    "--skip-welcome",
    "--skip-release-notes",
    "--user-data-dir", userData,
    "--extensions-dir", extensions
  ];

  try {
    if (previousVsix) {
      await runCli(code, [...common, "--install-extension", previousVsix, "--force"], "previous-version VSIX installation", () => isInstalled(extensions, previousVersion));
      if (!isInstalled(extensions, previousVersion)) throw new Error("Previous-version extension manifest is absent after installation.");
      const previousInventory = await readInventory(code, common);
      if (!previousInventory.includes(`${extensionId}@${previousVersion}`)) {
        throw new Error(`VS Code inventory did not report the expected previous version. Inventory: ${JSON.stringify(previousInventory)}`);
      }
      console.log(`PASS: ${extensionId}@${previousVersion} installed and inventory validated.`);

      await runCli(code, [...common, "--install-extension", vsix, "--force"], "VSIX upgrade to current version", () => isInstalled(extensions));
      if (!isInstalled(extensions, expectedVersion)) throw new Error("Current extension manifest is absent after upgrade.");
      const upgradedInventory = await readInventory(code, common);
      if (!upgradedInventory.includes(`${extensionId}@${expectedVersion}`) || upgradedInventory.includes(`${extensionId}@${previousVersion}`)) {
        throw new Error(`VS Code inventory does not show only the expected upgraded version. Inventory: ${JSON.stringify(upgradedInventory)}`);
      }
      console.log(`PASS: upgraded from ${previousVersion} to ${expectedVersion}; VS Code inventory confirms the current version.`);
    } else {
      await runCli(code, [...common, "--install-extension", vsix, "--force"], "clean VSIX installation", () => isInstalled(extensions));
      if (!isInstalled(extensions)) throw new Error("VS Code CLI returned success but the expected extension manifest is absent.");
      console.log(`PASS: ${extensionId}@${expectedVersion} installed and manifest validated.`);
    }

    await runCli(code, [...common, "--uninstall-extension", extensionId], "VSIX uninstall", () => !isInstalled(extensions));
    const installedIds = await readInventory(code, common);
    if (installedIds.some(item => item === extensionId || item.startsWith(`${extensionId}@`))) {
      throw new Error(`VS Code CLI still reports ${extensionId} as installed after uninstall. Inventory: ${JSON.stringify(installedIds)}`);
    }
    console.log("PASS: VS Code CLI inventory confirms the extension is uninstalled.");

    await runCli(code, [...common, "--install-extension", vsix, "--force"], "VSIX reinstall", () => isInstalled(extensions));
    if (!isInstalled(extensions)) throw new Error("Expected extension manifest is absent after reinstall.");
    const reinstalledInventory = await readInventory(code, common);
    if (!reinstalledInventory.includes(`${extensionId}@${expectedVersion}`)) {
      throw new Error(`VS Code inventory does not report the reinstalled current version. Inventory: ${JSON.stringify(reinstalledInventory)}`);
    }
    console.log(`PASS: ${extensionId}@${expectedVersion} reinstalled and manifest validated.`);
    console.log("PASS: VSIX lifecycle smoke completed in isolated user-data and extensions directories.");
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

main().catch(error => fail(error instanceof Error ? error.message : String(error)));
