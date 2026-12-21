const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { buildEngineArgs, takeOutputBudget, terminateProcessTree } = require("../out/engineClient.js");

test("builds an argument vector without shell command concatenation", () => {
  const args = buildEngineArgs(
    "C:\\Universal CI-CD\\cicd.ps1",
    "status",
    "C:\\Users\\Developer\\My Project"
  );

  assert.deepEqual(args, [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-File",
    "C:\\Universal CI-CD\\cicd.ps1",
    "status",
    "-ProjectPath",
    "C:\\Users\\Developer\\My Project"
  ]);
});

test("does not approve a pipeline unless approval is explicitly passed", () => {
  const args = buildEngineArgs("/opt/engine/cicd.ps1", "run", "/workspace", false);
  assert.equal(args.includes("-Approve"), false);
});

test("adds the approval switch only for an approved run", () => {
  const args = buildEngineArgs("/opt/engine/cicd.ps1", "run", "/workspace", true);
  assert.equal(args.at(-1), "-Approve");
});

test("passes the configured timeout to the PowerShell engine", () => {
  const args = buildEngineArgs("/opt/engine/cicd.ps1", "run", "/workspace", false, 90);
  assert.deepEqual(args.slice(-2), ["-TimeoutSeconds", "90"]);
});

test("does not add approval to read-only commands", () => {
  const args = buildEngineArgs("/opt/engine/cicd.ps1", "plan", "/workspace", true);
  assert.equal(args.includes("-Approve"), false);
});


test("buildEngineArgs passes UPS path as a separate argument", () => {
  const args = buildEngineArgs(
    "C:/Universal CI-CD/cicd.ps1",
    "inspect-ups",
    "C:/workspace/project",
    false,
    600,
    "C:/workspace/project/.cicd/pipeline.ups.json"
  );
  assert.deepEqual(args.slice(-2), [
    "-UpsPath",
    "C:/workspace/project/.cicd/pipeline.ups.json"
  ]);
});

test("supports lint as an approval-gated quality command", () => {
  const preview = buildEngineArgs("/opt/engine/cicd.ps1", "lint", "/workspace", false);
  const approved = buildEngineArgs("/opt/engine/cicd.ps1", "lint", "/workspace", true);
  assert.equal(preview.includes("-Approve"), false);
  assert.equal(approved.at(-1), "-Approve");
});

test("keeps structure inspection read-only even if caller passes approval", () => {
  const args = buildEngineArgs("/opt/engine/cicd.ps1", "inspect-structure", "/workspace", true);
  assert.equal(args.includes("-Approve"), false);
});

test("output budget accepts only the remaining prefix", () => {
  assert.deepEqual(takeOutputBudget(4, "abcdef"), { accepted: "abcd", exceeded: true });
});

test("output budget allows exact fit without truncation", () => {
  assert.deepEqual(takeOutputBudget(4, "abcd"), { accepted: "abcd", exceeded: false });
});

test("output budget rejects all data after exhaustion", () => {
  assert.deepEqual(takeOutputBudget(0, "more"), { accepted: "", exceeded: true });
});

test("output budget preserves empty chunks", () => {
  assert.deepEqual(takeOutputBudget(4, ""), { accepted: "", exceeded: false });
});


test("terminates a real descendant process on the current platform", { timeout: 10000 }, async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "universal-cicd-tree-"));
  const marker = path.join(directory, "descendant-survived.txt");
  const childScript = `setTimeout(() => require("node:fs").writeFileSync(${JSON.stringify(marker)}, "alive"), 1800)`;
  const parentScript = [
    'const { spawn } = require("node:child_process");',
    `const descendant = spawn(process.execPath, ["-e", ${JSON.stringify(childScript)}], { stdio: "ignore" });`,
    "console.log(descendant.pid);",
    'setInterval(() => {}, 1000);'
  ].join("\\n");

  const root = spawn(process.execPath, ["-e", parentScript], {
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"]
  });

  try {
    await new Promise((resolve, reject) => {
      let output = "";
      const startupTimeout = setTimeout(() => reject(new Error("Process fixture did not start")), 3000);
      root.stdout.setEncoding("utf8");
      root.stdout.on("data", (chunk) => {
        output += chunk;
        if (output.length > 0) {
          clearTimeout(startupTimeout);
          resolve();
        }
      });
      root.once("error", reject);
    });

    terminateProcessTree(root);
    await new Promise((resolve) => root.once("close", resolve));
    await new Promise((resolve) => setTimeout(resolve, 2200));
    assert.equal(fs.existsSync(marker), false, "descendant remained alive after tree termination");
  } finally {
    if (root.exitCode === null && root.signalCode === null) {
      terminateProcessTree(root);
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
