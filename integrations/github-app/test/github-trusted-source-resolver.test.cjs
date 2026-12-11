const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { GitHubTrustedSourceResolver } = require("../dist/github-trusted-source-resolver.js");

const headSha = "a".repeat(40);
const treeSha = "b".repeat(40);

function blobSha(value) {
  const bytes = Buffer.from(value);
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function response(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function request(overrides = {}) {
  return {
    workerId: "worker-1",
    jobId: "job-1",
    repository: "acme/widgets",
    pullRequestNumber: 12,
    headSha,
    leaseGeneration: 2,
    policySha256: "c".repeat(64),
    allowedCapabilities: ["lint"],
    resources: { timeoutSeconds: 60, memoryLimitMb: 2048, cpuLimit: 1 },
    ...overrides
  };
}

function fixture(options = {}) {
  const calls = [];
  const invalidated = [];
  const files = [
    { path: "src/app.js", mode: "100644", type: "blob", sha: blobSha("hello"), size: 5 },
    { path: "scripts/run.sh", mode: "100755", type: "blob", sha: blobSha("#!/bin/sh"), size: 9 }
  ];
  const blobs = new Map([
    [files[0].sha, { sha: files[0].sha, size: 5, encoding: "base64", content: Buffer.from("hello").toString("base64") }],
    [files[1].sha, { sha: files[1].sha, size: 9, encoding: "base64", content: Buffer.from("#!/bin/sh").toString("base64") }]
  ]);
  let pullReads = 0;
  const fetch = async (url, init) => {
    calls.push({ url, init });
    if (url.includes("/pulls/12")) {
      pullReads += 1;
      const sha = options.headSequence?.[pullReads - 1] ?? options.headSha ?? headSha;
      return response({ state: "open", head: { sha, repo: { full_name: options.headRepository ?? "acme/widgets" } } });
    }
    if (url.includes("/git/commits/")) return response({ sha: headSha, tree: { sha: treeSha } });
    if (url.includes("/git/trees/")) {
      return response({
        sha: options.treeSha ?? treeSha,
        truncated: options.truncated ?? false,
        tree: options.tree ?? files
      });
    }
    if (url.includes("/git/blobs/")) {
      const sha = url.split("/").pop();
      return response(options.blobOverride ?? blobs.get(sha));
    }
    throw new Error("unexpected URL " + url);
  };
  const resolver = new GitHubTrustedSourceResolver({
    installationId: 99,
    tokenProvider: {
      async getToken(id) { assert.equal(id, 99); return "ghs-test-token"; },
      invalidate(id) { invalidated.push(id); }
    },
    fetch,
    ...options.resolverOptions
  });
  return { resolver, calls, invalidated, files, blobs };
}

test("reads only the exact current PR SHA and verifies Git blob bytes", async () => {
  const { resolver, calls } = fixture();
  const result = await resolver.resolveSourceFiles(request(), new AbortController().signal);
  assert.deepEqual(result.map(file => file.path), ["scripts/run.sh", "src/app.js"]);
  assert.equal(Buffer.from(result[0].content).toString("utf8"), "#!/bin/sh");
  assert.equal(Buffer.from(result[1].content).toString("utf8"), "hello");
  assert.equal(calls.filter(call => call.url.includes("/pulls/12")).length, 2);
  assert.ok(calls.every(call => call.init.headers.authorization === "Bearer ghs-test-token"));
  assert.ok(calls.every(call => call.init.redirect === "error"));
});

test("refuses a PR whose current head differs from the signed grant", async () => {
  const { resolver, calls } = fixture({ headSha: "d".repeat(40) });
  await assert.rejects(() => resolver.resolveSourceFiles(request(), new AbortController().signal), /head changed/);
  assert.equal(calls.length, 1);
});

test("rechecks the PR head after blob transfer to detect concurrent updates", async () => {
  const { resolver } = fixture({ headSequence: [headSha, "d".repeat(40)] });
  await assert.rejects(() => resolver.resolveSourceFiles(request(), new AbortController().signal), /head changed/);
});

test("rejects symlinks and submodules before fetching blobs", async () => {
  const { resolver, calls } = fixture({
    tree: [{ path: "link", mode: "120000", type: "blob", sha: "e".repeat(40), size: 4 }]
  });
  await assert.rejects(() => resolver.resolveSourceFiles(request(), new AbortController().signal), /symlink or submodule/);
  assert.equal(calls.some(call => call.url.includes("/git/blobs/")), false);
});

test("rejects unsafe paths, including traversal and .git entries", async () => {
  for (const path of ["../escape.txt", ".git/config"]) {
    const { resolver } = fixture({
      tree: [{ path, mode: "100644", type: "blob", sha: "e".repeat(40), size: 1 }]
    });
    await assert.rejects(() => resolver.resolveSourceFiles(request(), new AbortController().signal), /unsafe source path/);
  }
});

test("rejects truncated trees and source limits before blob transfer", async () => {
  const truncated = fixture({ truncated: true });
  await assert.rejects(() => truncated.resolver.resolveSourceFiles(request(), new AbortController().signal), /truncated or unverified source tree/);
  const limited = fixture({ resolverOptions: { maxFiles: 1 } });
  await assert.rejects(() => limited.resolver.resolveSourceFiles(request(), new AbortController().signal), /file count exceeds/);
  assert.equal(limited.calls.some(call => call.url.includes("/git/blobs/")), false);
});

test("rejects blob content whose Git object SHA does not match the tree", async () => {
  const expectedSha = blobSha("hello");
  const { resolver } = fixture({
    tree: [{ path: "a.txt", mode: "100644", type: "blob", sha: expectedSha, size: 5 }],
    blobOverride: {
      sha: expectedSha,
      size: 5,
      encoding: "base64",
      content: Buffer.from("jello").toString("base64")
    }
  });
  await assert.rejects(() => resolver.resolveSourceFiles(request(), new AbortController().signal), /integrity verification/);
});

test("invalidates the installation token after an API 401", async () => {
  const invalidated = [];
  const resolver = new GitHubTrustedSourceResolver({
    installationId: 99,
    tokenProvider: {
      async getToken() { return "expired-token"; },
      invalidate(id) { invalidated.push(id); }
    },
    async fetch() { return response({ message: "bad credentials" }, 401); }
  });
  await assert.rejects(() => resolver.resolveSourceFiles(request(), new AbortController().signal), /HTTP 401/);
  assert.deepEqual(invalidated, [99]);
});

test("rejects an already-aborted checkout before requesting a token", async () => {
  let tokenCalls = 0;
  const resolver = new GitHubTrustedSourceResolver({
    installationId: 99,
    tokenProvider: {
      async getToken() { tokenCalls += 1; return "token"; },
      invalidate() {}
    },
    async fetch() { throw new Error("must not fetch"); }
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => resolver.resolveSourceFiles(request(), controller.signal), /cancelled/);
  assert.equal(tokenCalls, 0);
});

test("rejects commit and tree identities that do not match the requested head", async () => {
  const badCommit = fixture();
  badCommit.resolver = new GitHubTrustedSourceResolver({
    installationId: 99,
    tokenProvider: {
      async getToken() { return "ghs-test-token"; },
      invalidate() {}
    },
    async fetch(url) {
      if (url.includes("/pulls/12")) return response({ state: "open", head: { sha: headSha, repo: { full_name: "acme/widgets" } } });
      if (url.includes("/git/commits/")) return response({ sha: "d".repeat(40), tree: { sha: treeSha } });
      throw new Error("unexpected URL");
    }
  });
  await assert.rejects(() => badCommit.resolver.resolveSourceFiles(request(), new AbortController().signal), /does not match the authorized head SHA/);

  const badTree = fixture({ treeSha: "d".repeat(40) });
  await assert.rejects(() => badTree.resolver.resolveSourceFiles(request(), new AbortController().signal), /does not match the authorized commit tree/);
});

test("enforces total source byte limits before downloading any blob", async () => {
  const { resolver, calls } = fixture({ resolverOptions: { maxTotalBytes: 10, maxFileBytes: 10 } });
  await assert.rejects(() => resolver.resolveSourceFiles(request(), new AbortController().signal), /source size exceeds/);
  assert.equal(calls.some(call => call.url.includes("/git/blobs/")), false);
});

test("uses the PR head repository for forked source code and revalidates it", async () => {
  const calls = [];
  const resolver = new GitHubTrustedSourceResolver({
    installationId: 99,
    tokenProvider: {
      async getToken() { return "ghs-test-token"; },
      invalidate() {}
    },
    async fetch(url) {
      calls.push(url);
      if (url.includes("/pulls/12")) {
        return response({ state: "open", head: { sha: headSha, repo: { full_name: "contributor/widgets-fork" } } });
      }
      if (url.includes("/git/commits/")) {
        return response({ sha: headSha, tree: { sha: treeSha } });
      }
      if (url.includes("/git/trees/")) {
        return response({ sha: treeSha, truncated: false, tree: [] });
      }
      throw new Error("unexpected URL " + url);
    }
  });
  const result = await resolver.resolveSourceFiles(request(), new AbortController().signal);
  assert.deepEqual(result, []);
  assert.ok(calls.some(url => url.includes("/repos/contributor/widgets-fork/git/commits/")));
  assert.equal(calls.filter(url => url.includes("/pulls/12")).length, 2);
});

test("refuses closed pull requests before reading source", async () => {
  const resolver = new GitHubTrustedSourceResolver({
    installationId: 99,
    tokenProvider: {
      async getToken() { return "ghs-test-token"; },
      invalidate() {}
    },
    async fetch() {
      return response({ state: "closed", head: { sha: headSha, repo: { full_name: "acme/widgets" } } });
    }
  });
  await assert.rejects(() => resolver.resolveSourceFiles(request(), new AbortController().signal), /closed or its head changed/);
});
