const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { createGitHubVercelSandboxProvider } = require("../dist/github-vercel-sandbox-provider.js");

const headSha = "a".repeat(40);
const treeSha = "b".repeat(40);
const blob = Buffer.from("ok");
const blobSha = createHash("sha1").update(`blob ${blob.length}\0`).update(blob).digest("hex");

const request = {
  workerId: "worker-1",
  jobId: "job-1",
  repository: "acme/repo",
  pullRequestNumber: 7,
  headSha,
  leaseGeneration: 2,
  policySha256: "c".repeat(64),
  allowedCapabilities: ["lint"],
  resources: { timeoutSeconds: 60, memoryLimitMb: 2048, cpuLimit: 1 }
};

function json(value) {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" }
  });
}

function fixture(fetchOptions = {}) {
  const events = [];
  const writes = [];
  const creates = [];
  const commands = [];
  const sandbox = {
    sandboxId: "sandbox-composed",
    async writeFiles(files) { events.push("write"); writes.push(files); },
    async runCommand(command, args, commandOptions) {
      events.push("run-command");
      commands.push({ command, args, commandOptions });
      return { exitCode: 0, async stdout() { return ""; }, async stderr() { return ""; } };
    },
    async stop() { events.push("delete"); }
  };
  const sdk = {
    async create(options) { events.push("create"); creates.push(options); return sandbox; }
  };
  const fetch = async (url, init) => {
    events.push(url);
    if (url.includes("/pulls/7")) {
      return json({
        state: "open",
        head: {
          sha: fetchOptions.headSha ?? headSha,
          repo: { full_name: "contributor/repo-fork" }
        }
      });
    }
    if (url.includes("/git/commits/")) {
      return json({ sha: headSha, tree: { sha: treeSha } });
    }
    if (url.includes("/git/trees/")) {
      return json({
        sha: treeSha,
        truncated: false,
        tree: fetchOptions.tree ?? [
          { path: "app.js", mode: "100644", type: "blob", sha: blobSha, size: blob.length }
        ]
      });
    }
    if (url.includes("/git/blobs/")) {
      return json({
        sha: blobSha,
        size: blob.length,
        encoding: "base64",
        content: blob.toString("base64")
      });
    }
    throw new Error("unexpected URL " + url);
  };
  const provider = createGitHubVercelSandboxProvider({
    sdk,
    image: "registry.example/runner@sha256:" + "d".repeat(64),
    installationId: 99,
    tokenProvider: {
      async getToken() { return "ghs-installation-token"; },
      invalidate() {}
    },
    githubFetch: fetch,
    maxSourceFiles: 10,
    maxSourceBytes: 1024,
    ...(fetchOptions.providerOptions ?? {}),
    ...(fetchOptions.useDefaultExecutor ? {} : {
      async executeApprovedCapabilities() {
        events.push("execute");
        return {
          exitCode: 0,
          startedAt: "2026-12-10T10:00:00.000Z",
          completedAt: "2026-12-10T10:00:01.000Z"
        };
      }
    })
  });
  return { provider, events, writes, creates, commands };
}

test("composes fork-aware exact-SHA checkout before creating the Vercel sandbox", async () => {
  const { provider, events, writes, creates } = fixture();
  const handle = await provider.start(request, new AbortController().signal);
  assert.equal(creates.length, 1);
  assert.deepEqual(writes[0].map(file => file.path), ["/vercel/sandbox/workspace/app.js"]);
  assert.equal(Buffer.from(writes[0][0].content).toString("utf8"), "ok");
  const createIndex = events.indexOf("create");
  const blobIndex = events.findIndex(event => typeof event === "string" && event.includes("/git/blobs/"));
  assert.ok(blobIndex >= 0 && blobIndex < createIndex);
  assert.ok(events.some(event => typeof event === "string" && event.includes("/repos/contributor/repo-fork/git/commits/")));
  const result = await handle.wait();
  assert.equal(result.executionId, "sandbox-composed");
  assert.equal(events.at(-1), "execute");
  await handle.dispose();
  assert.equal(events.at(-1), "delete");
});

test("does not create a sandbox when the current PR head is stale", async () => {
  const { provider, creates } = fixture({ headSha: "e".repeat(40) });
  await assert.rejects(() => provider.start(request, new AbortController().signal), /head changed/);
  assert.equal(creates.length, 0);
});

test("does not create a sandbox when the trusted tree contains a symlink", async () => {
  const { provider, creates } = fixture({
    tree: [{ path: "link", mode: "120000", type: "blob", sha: "f".repeat(40), size: 4 }]
  });
  await assert.rejects(() => provider.start(request, new AbortController().signal), /symlink or submodule/);
  assert.equal(creates.length, 0);
});

test("automatically composes the fixed image-owned runner when no custom executor is supplied", async () => {
  const { provider, commands, events } = fixture({ useDefaultExecutor: true });
  const handle = await provider.start(request, new AbortController().signal);
  const result = await handle.wait();
  assert.equal(result.exitCode, 0);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].command, "/opt/uci/bin/uci-runner");
  assert.deepEqual(commands[0].args.slice(0, 5), [
    "execute", "-Capability", "lint",
    "-Workspace", "/vercel/sandbox/workspace"
  ]);
  assert.equal(commands[0].args[5], "-TimeoutMs");
  const remainingTimeoutMs = Number(commands[0].args[6]);
  assert.ok(Number.isSafeInteger(remainingTimeoutMs) && remainingTimeoutMs > 0 && remainingTimeoutMs <= 60_000);
  assert.deepEqual(commands[0].args.slice(7), ["-OutputFormat", "Json"]);
  assert.equal(commands[0].commandOptions.cwd, "/vercel/sandbox/workspace");
  assert.ok(events.includes("run-command"));
  await handle.dispose();
});

test("rejects conflicting workspace paths between source upload and approved executor", () => {
  assert.throws(() => fixture({
    useDefaultExecutor: true,
    providerOptions: {
      workspacePath: "/workspace/source",
      approvedExecutor: { workspacePath: "/workspace/executor" }
    }
  }), /workspace paths must match/);
});
