const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  DockerSandboxProvider,
  NodeDockerSandboxCommandRunner
} = require("../out/dockerSandboxProvider.js");
const { digestExecutionRequest } = require("../out/executionApproval.js");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "uci-docker-test-"));
const workspaceUri = pathToFileURL(root).toString();
const digest = "a".repeat(64);
const request = {
  protocolVersion: "1", requestId: "req-docker-1", createdAt: "2026-11-29T20:00:00Z",
  workspace: { canonicalUri: workspaceUri, identityDigest: digest },
  source: { format: "universal-workflow-graph", version: "1", documentDigest: digest, jobId: "build", stepId: "compile" },
  adapter: { id: "node-build", version: "1.0.0", catalogDigest: digest },
  invocation: { executableId: "node-build", args: ["--version"], workingDirectory: root, environmentKeys: [] },
  action: ["tool-execution"],
  limits: { timeoutMs: 30_000, maxStdoutBytes: 1024, maxStderrBytes: 1024, maxProcesses: 2 },
  policyRevision: "policy-v1"
};
function fakeRunner(results = []) {
  const calls = [];
  return {
    calls,
    async run(executable, args, options) {
      calls.push({ executable, args: [...args], options });
      return results.shift() ?? {
        exitCode: 0, stdoutBytes: 0, stderrBytes: 0,
        stdoutPreview: "", stderrPreview: "", timedOut: false,
        stdoutLimitExceeded: false, stderrLimitExceeded: false
      };
    }
  };
}
function commandResult(overrides = {}) {
  return {
    exitCode: 0, stdoutBytes: 12, stderrBytes: 0,
    stdoutPreview: "", stderrPreview: "", timedOut: false,
    stdoutLimitExceeded: false, stderrLimitExceeded: false,
    ...overrides
  };
}
function provider(runner, overrides = {}) {
  return new DockerSandboxProvider({
    runtimeImage: "ghcr.io/universal-cicd/runner@sha256:" + "b".repeat(64),
    adapters: { "node-build": { version: "1.0.0", entrypoint: "/usr/bin/node" } },
    appVersion: "0.9.2",
    createReceiptId: () => "receipt-docker-1",
    now: (() => {
      let tick = 0;
      return () => new Date(Date.parse("2026-11-29T20:00:00Z") + tick++ * 1000);
    })(),
    runner,
    ...overrides
  });
}
async function executeResult(runner, requestValue = request) {
  return provider(runner).execute({ request: requestValue, grantId: "grant-1" });
}

test("declares strict read-only, networkless and ephemeral container capabilities", () => {
  const instance = provider(fakeRunner());
  assert.equal(instance.capabilities.isolation, "ephemeral");
  assert.equal(instance.capabilities.workspaceAccess, "read-only");
  assert.equal(instance.capabilities.networkAccess, "disabled");
  assert.equal(instance.capabilities.secretAccess, "workspace-files-readable");
  assert.equal(instance.capabilities.hostFilesystemAccess, "disabled");
});

test("builds a hardened Docker command with a pinned image and read-only workspace", async () => {
  const runner = fakeRunner([commandResult(), commandResult({ stdoutPreview: "" })]);
  await executeResult(runner);
  const run = runner.calls[0];
  assert.equal(run.executable, "docker");
  assert.ok(run.args.includes("--pull=never"));
  assert.ok(run.args.includes("--network=none"));
  assert.ok(run.args.includes("--read-only"));
  assert.ok(run.args.includes("--cap-drop=ALL"));
  assert.ok(run.args.includes("--security-opt=no-new-privileges:true"));
  assert.ok(run.args.includes("--log-driver=none"));
  assert.ok(run.args.some(arg => arg.includes("uid=65532,gid=65532,mode=1777")));
  assert.ok(run.args.some(arg => arg.includes("target=/workspace,readonly")));
  assert.ok(run.args.includes("/usr/bin/node"));
  assert.ok(run.args.includes("ghcr.io/universal-cicd/runner@sha256:" + "b".repeat(64)));
  assert.ok(!run.args.some(arg => arg.startsWith("TOKEN=")));
  assert.deepEqual(runner.calls[1].args.slice(0, 3), ["ps", "-aq", "--filter"]);
});

test("returns a receipt bound to request, grant, adapter and policy without output previews", async () => {
  const runner = fakeRunner([commandResult({ stdoutBytes: 12 }), commandResult()]);
  const result = await executeResult(runner);
  assert.equal(result.outcome, "succeeded");
  assert.equal(result.requestDigest, digestExecutionRequest(request));
  assert.equal(result.grantId, "grant-1");
  assert.equal(result.adapterId, "node-build");
  assert.equal(result.stdout.bytes, 12);
  assert.equal(result.stdout.redactedPreview, undefined);
});

test("kills execution on timeout or output overflow and verifies cleanup", async () => {
  const timedRunner = fakeRunner([
    commandResult({ exitCode: null, timedOut: true }),
    commandResult()
  ]);
  const timed = await executeResult(timedRunner);
  assert.equal(timed.outcome, "timed-out");
  assert.ok(timed.warnings.includes("execution_timeout_reached"));

  const outputRunner = fakeRunner([
    commandResult({ exitCode: null, stdoutBytes: 2048, stdoutLimitExceeded: true }),
    commandResult()
  ]);
  const output = await executeResult(outputRunner);
  assert.equal(output.outcome, "failed");
  assert.equal(output.stdout.bytes, 1024);
  assert.equal(output.stdout.truncated, true);
});

test("rejects unpinned images, untrusted adapters and unsafe entrypoints", async () => {
  assert.throws(() => provider(fakeRunner(), { runtimeImage: "runner:latest" }), /repository sha256 digest or local sha256 image ID/);
  const untrusted = provider(fakeRunner(), {
    adapters: { "other-adapter": { version: "1.0.0", entrypoint: "/usr/bin/node" } }
  });
  await assert.rejects(() => untrusted.execute({ request, grantId: "grant-1" }), /not registered/);
  assert.throws(() => provider(fakeRunner(), {
    adapters: { "node-build": { version: "1.0.0", entrypoint: "/bin/../bin/sh" } }
  }), /runtime registry contains an invalid entry/);
});

test("rejects workspace escape, process-limit overflow and adapter version mismatch", async () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "uci-outside-"));
  try {
    const escaped = { ...request, invocation: { ...request.invocation, workingDirectory: outside } };
    await assert.rejects(() => executeResult(fakeRunner(), escaped), /escapes the canonical workspace/);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
  }

  const tooMany = { ...request, limits: { ...request.limits, maxProcesses: 3 } };
  const lowCapacity = provider(fakeRunner(), { maxProcesses: 2 });
  await assert.rejects(() => lowCapacity.execute({ request: tooMany, grantId: "grant-1" }), /exceeds Docker provider capability/);

  const wrongVersion = provider(fakeRunner(), {
    adapters: { "node-build": { version: "2.0.0", entrypoint: "/usr/bin/node" } }
  });
  await assert.rejects(() => wrongVersion.execute({ request, grantId: "grant-1" }), /not registered/);
});

test("fails closed if container cleanup cannot be verified", async () => {
  const runner = fakeRunner([
    commandResult(),
    commandResult({ exitCode: 1 })
  ]);
  await assert.rejects(() => executeResult(runner), /cleanup/);
});

test("Node command runner rejects invalid limits", async () => {
  const runner = new NodeDockerSandboxCommandRunner();
  await assert.rejects(() => runner.run("docker", ["version"], {
    timeoutMs: 0, maxStdoutBytes: 10, maxStderrBytes: 10
  }), /limits are invalid/);
});

test.after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});


test("accepts immutable local Docker image IDs without a registry push", () => {
  const localImageId = "sha256:" + "c".repeat(64);
  assert.doesNotThrow(() => provider(fakeRunner(), { runtimeImage: localImageId }));
});

test("snapshots the trusted adapter registry at provider construction", async () => {
  const runtime = { version: "1.0.0", entrypoint: "/usr/bin/node" };
  const runner = fakeRunner([commandResult(), commandResult()]);
  const instance = provider(runner, { adapters: { "node-build": runtime } });
  runtime.entrypoint = "/bin/sh";
  await instance.execute({ request, grantId: "grant-1" });
  assert.ok(runner.calls[0].args.includes("/usr/bin/node"));
  assert.ok(!runner.calls[0].args.includes("/bin/sh"));
});

test("always attempts cleanup even if the completion clock fails", async () => {
  const runner = fakeRunner([commandResult(), commandResult()]);
  let tick = 0;
  const instance = provider(runner, {
    now: () => {
      tick += 1;
      return tick === 1 ? new Date("2026-11-29T20:00:00Z") : new Date("invalid");
    }
  });
  await assert.rejects(() => instance.execute({ request, grantId: "grant-1" }), /clock returned an invalid date/);
  assert.equal(runner.calls.length, 2);
});

test("uses a unique container name for each attempt of the same request", async () => {
  const firstRunner = fakeRunner([commandResult(), commandResult()]);
  const secondRunner = fakeRunner([commandResult(), commandResult()]);
  await executeResult(firstRunner);
  await executeResult(secondRunner);
  const firstName = firstRunner.calls[0].args[firstRunner.calls[0].args.indexOf("--name") + 1];
  const secondName = secondRunner.calls[0].args[secondRunner.calls[0].args.indexOf("--name") + 1];
  assert.match(firstName, /^uci-[0-9a-f-]{36}$/);
  assert.match(secondName, /^uci-[0-9a-f-]{36}$/);
  assert.notEqual(firstName, secondName);
  assert.match(firstRunner.calls[1].args[3], new RegExp("^name=\\^/" + firstName + "\\$"));
});
