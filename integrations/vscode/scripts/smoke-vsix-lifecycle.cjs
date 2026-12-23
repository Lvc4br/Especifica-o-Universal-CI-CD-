#!/usr/bin/env node
"use strict";

const { spawn } = require("node:child_process");
const { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { basename, resolve } = require("node:path");

const TIMEOUT_MS = 90_000;
const extensionId = "lvc4br.universal-cicd-vscode";
const expectedVersion = "0.9.2";

function fail(message) {
  console.error(`VSIX lifecycle smoke test failed: ${message}`);
  process.exitCode = 1;
}

function installedManifest(extensionsDir) {
  const manifestPath = resolve(extensionsDir, `${extensionId}-${expectedVersion}`, "package.json");
  if (!existsSync(manifestPath)) return null;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (typeof manifest.publisher !== "string" || manifest.publisher.toLowerCase() !== "lvc4br" || manifest.name !== "universal-cicd-vscode" || manifest.version !== expectedVersion) {
      throw new Error(`Unexpected extension manifest at ${manifestPath}`);
    }
    return manifest;
  } catch (error) {
    throw new Error(`Installed extension manifest is invalid: ${error.message}`);
  }
}

function isMarkedObsolete(extensionsDir) {
  const obsoletePath = resolve(extensionsDir, ".obsolete");
  if (!existsSync(obsoletePath)) return false;

  let obsolete;
  try {
    obsolete = JSON.parse(readFileSync(obsoletePath, "utf8"));
  } catch (error) {
    throw new Error(`VS Code obsolete-extension registry is invalid: ${error.message}`);
  }
  if (!obsolete || typeof obsolete !== "object" || Array.isArray(obsolete)) {
    throw new Error("VS Code obsolete-extension registry must be a JSON object.");
  }

  return obsolete[`${extensionId}-${expectedVersion}`] === true;
}

function isInstalled(extensionsDir) {
  return installedManifest(extensionsDir) !== null && !isMarkedObsolete(extensionsDir);
}

async function waitForUninstall(extensionsDir, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isInstalled(extensionsDir)) return true;
    await new Promise(resolvePromise => setTimeout(resolvePromise, 250));
  }
  return !isInstalled(extensionsDir);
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

async function main() {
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
    await runCli(code, [...common, "--install-extension", vsix, "--force"], "clean VSIX installation", () => isInstalled(extensions));
    if (!isInstalled(extensions)) throw new Error("VS Code CLI returned success but the expected extension manifest is absent.");
    console.log(`PASS: ${extensionId}@${expectedVersion} installed and manifest validated.`);

    await runCli(code, [...common, "--uninstall-extension", extensionId], "VSIX uninstall", () => !isInstalled(extensions));
    if (!(await waitForUninstall(extensions))) {
      const obsoletePath = resolve(extensions, ".obsolete");
      let obsoleteContents = "<missing>";
      if (existsSync(obsoletePath)) {
        try {
          obsoleteContents = readFileSync(obsoletePath, "utf8");
        } catch (error) {
          obsoleteContents = "<unreadable: " + error.message + ">";
        }
      }
      const extensionEntries = existsSync(extensions) ? readdirSync(extensions) : [];
      throw new Error("Extension remains active 15s after uninstall. .obsolete=" + obsoleteContents + "; extension entries=" + JSON.stringify(extensionEntries));
    }
    console.log("PASS: extension is no longer active; VS Code recorded its deferred cleanup in the .obsolete registry.");

    await runCli(code, [...common, "--install-extension", vsix, "--force"], "VSIX reinstall", () => isInstalled(extensions));
    if (!isInstalled(extensions)) throw new Error("Expected extension manifest is absent after reinstall.");
    console.log(`PASS: ${extensionId}@${expectedVersion} reinstalled and manifest validated.`);
    console.log("PASS: VSIX lifecycle smoke completed in isolated user-data and extensions directories.");
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
}

main().catch(error => fail(error instanceof Error ? error.message : String(error)));
