const test = require("node:test");
const assert = require("node:assert/strict");
const { VercelSandboxProvider } = require("../dist/vercel-sandbox-provider.js");

const request = {
  workerId: "worker-1",
  jobId: "job-1",
  repository: "acme/repo",
  pullRequestNumber: 7,
  headSha: "a".repeat(40),
  leaseGeneration: 3,
  policySha256: "b".repeat(64),
  allowedCapabilities: ["lint"],
  resources: { timeoutSeconds: 60, memoryLimitMb: 2048, cpuLimit: 1 }
};

function fixture(overrides = {}) {
  const calls = [];
  const sandbox = {
    sandboxId: "sbx-test",
    async writeFiles(files) { calls.push(["writeFiles", files]); },
    async stop() { calls.push(["stop"]); },
    async runCommand() { throw new Error("commands must be executed only by trusted plan executor"); }
  };
  const sdk = {
    async create(options) { calls.push(["create", options]); return sandbox; }
  };
  const provider = new VercelSandboxProvider({
    sdk,
    image: "registry.example/uci-runner@sha256:" + "c".repeat(64),
    async resolveSourceFiles() {
      return [{ path: "src/index.js", content: Buffer.from("console.log('ok')") }];
    },
    async executeApprovedCapabilities() {
      return {
        exitCode: 0,
        startedAt: "2026-12-09T12:00:00.000Z",
        completedAt: "2026-12-09T12:00:01.000Z"
      };
    },
    ...overrides
  });
  return { provider, calls, sandbox };
}

test("creates a non-persistent microVM with explicit deny-all egress and pinned image", async () => {
  const { provider, calls } = fixture();
  const handle = await provider.start(request, new AbortController().signal);
  const create = calls.find(call => call[0] === "create")[1];
  assert.equal(create.persistent, false);
  assert.equal(create.networkPolicy, "deny-all");
  assert.match(create.image, /@sha256:/);
  assert.deepEqual(create.resources, { vcpus: 1 });
  const result = await handle.wait();
  assert.equal(result.exitCode, 0);
  assert.equal(result.executionId, "sbx-test");
  await handle.dispose();
  assert.deepEqual(calls.filter(call => call[0] === "stop"), [["stop"]]);
});

test("uploads only bounded, validated relative source paths", async () => {
  const { provider, calls } = fixture();
  const handle = await provider.start(request, new AbortController().signal);
  const uploaded = calls.find(call => call[0] === "writeFiles")[1];
  assert.equal(uploaded[0].path, "/vercel/sandbox/workspace/src/index.js");
  await handle.dispose();
});

test("rejects path traversal before provisioning any microVM", async () => {
  const { provider, calls } = fixture({
    async resolveSourceFiles() {
      return [{ path: "../escape", content: Buffer.from("no") }];
    }
  });
  await assert.rejects(() => provider.start(request, new AbortController().signal), /unsafe source path/);
  assert.equal(calls.some(call => call[0] === "create"), false);
  assert.equal(calls.some(call => call[0] === "stop"), false);
});

test("rejects an image that is not pinned by sha256 digest", () => {
  assert.throws(() => fixture({ image: "registry.example/uci-runner:latest" }), /pinned by sha256/);
});

test("rejects memory requests that do not match the Vercel vCPU allocation", async () => {
  const { provider, calls } = fixture();
  await assert.rejects(() => provider.start({
    ...request,
    resources: { ...request.resources, memoryLimitMb: 1024 }
  }, new AbortController().signal), /exactly match/);
  assert.equal(calls.some(call => call[0] === "create"), false);
});

test("enforces the connected Hobby plan 45-minute session ceiling by default", async () => {
  const { provider, calls } = fixture();
  await assert.rejects(() => provider.start({
    ...request,
    resources: { ...request.resources, timeoutSeconds: 2701 }
  }, new AbortController().signal), /plan limit/);
  assert.equal(calls.some(call => call[0] === "create"), false);
});


test("enforces configured source file and byte limits", async () => {
  const { provider, calls } = fixture({
    maxSourceFiles: 1,
    maxSourceBytes: 2,
    async resolveSourceFiles() {
      return [{ path: "src/index.js", content: Buffer.from("too large") }];
    }
  });
  await assert.rejects(() => provider.start(request, new AbortController().signal), /byte limit/);
  assert.equal(calls.some(call => call[0] === "create"), false);
  assert.equal(calls.some(call => call[0] === "stop"), false);
});

test("allows cleanup retry when the first sandbox stop fails", async () => {
  let stopAttempts = 0;
  const retrySandbox = {
    sandboxId: "sbx-retry",
    async writeFiles() {},
    async stop() {
      stopAttempts += 1;
      if (stopAttempts === 1) throw new Error("temporary stop failure");
    }
  };
  const retryProvider = new VercelSandboxProvider({
    sdk: { async create() { return retrySandbox; } },
    image: "registry.example/uci-runner@sha256:" + "c".repeat(64),
    async resolveSourceFiles() { return []; },
    async executeApprovedCapabilities() {
      return { exitCode: 0, startedAt: "2026-12-09T12:00:00.000Z", completedAt: "2026-12-09T12:00:01.000Z" };
    }
  });
  const handle = await retryProvider.start(request, new AbortController().signal);
  await assert.rejects(() => handle.dispose(), /temporary stop failure/);
  await handle.dispose();
  assert.equal(stopAttempts, 2);
});


test("enforces the connected Hobby plan four-vCPU ceiling", async () => {
  const { provider, calls } = fixture();
  await assert.rejects(() => provider.start({
    ...request,
    resources: { timeoutSeconds: 60, memoryLimitMb: 12288, cpuLimit: 6 }
  }, new AbortController().signal), /configured Vercel plan limit/);
  assert.equal(calls.some(call => call[0] === "create"), false);
});

test("rejects non-canonical workspace roots before writing source files", async () => {
  const { provider, calls } = fixture({ workspacePath: "/vercel//sandbox/workspace" });
  await assert.rejects(() => provider.start(request, new AbortController().signal), /absolute safe POSIX path/);
  assert.equal(calls.some(call => call[0] === "create"), false);
  assert.equal(calls.some(call => call[0] === "writeFiles"), false);
});


test("retries cleanup when source upload fails after provisioning", async () => {
  let stopAttempts = 0;
  const provider = new VercelSandboxProvider({
    sdk: {
      async create() {
        return {
          async writeFiles() { throw new Error("source upload failed"); },
          async stop() {
            stopAttempts += 1;
            if (stopAttempts === 1) throw new Error("transient stop failure");
          }
        };
      }
    },
    image: "registry.example/uci-runner@sha256:" + "c".repeat(64),
    async resolveSourceFiles() {
      return [{ path: "src/index.js", content: Buffer.from("valid") }];
    },
    async executeApprovedCapabilities() {
      throw new Error("executor must not start");
    }
  });
  await assert.rejects(() => provider.start(request, new AbortController().signal), /source upload failed/);
  assert.equal(stopAttempts, 2);
});

test("surfaces repeated cleanup failure after source upload instead of hiding a live sandbox", async () => {
  let stopAttempts = 0;
  const provider = new VercelSandboxProvider({
    sdk: {
      async create() {
        return {
          async writeFiles() { throw new Error("source upload failed"); },
          async stop() {
            stopAttempts += 1;
            throw new Error("stop unavailable");
          }
        };
      }
    },
    image: "registry.example/uci-runner@sha256:" + "c".repeat(64),
    async resolveSourceFiles() {
      return [{ path: "src/index.js", content: Buffer.from("valid") }];
    },
    async executeApprovedCapabilities() {
      throw new Error("executor must not start");
    }
  });
  await assert.rejects(
    () => provider.start(request, new AbortController().signal),
    error => error instanceof AggregateError && /cleanup retries were unsuccessful/.test(error.message)
  );
  assert.equal(stopAttempts, 2);
});

test("rejects unsupported odd vCPU allocations before provisioning", async () => {
  const { provider, calls } = fixture();
  await assert.rejects(() => provider.start({
    ...request,
    resources: { timeoutSeconds: 60, memoryLimitMb: 6144, cpuLimit: 3 }
  }, new AbortController().signal), /one or an even number/);
  assert.equal(calls.some(call => call[0] === "create"), false);
});

test("does not provision a VM when the trusted resolver rejects a stale PR head", async () => {
  const { provider, calls } = fixture({
    async resolveSourceFiles() {
      throw new Error("pull request head changed; exact-SHA checkout refused");
    }
  });
  await assert.rejects(() => provider.start(request, new AbortController().signal), /head changed/);
  assert.equal(calls.some(call => call[0] === "create"), false);
});
