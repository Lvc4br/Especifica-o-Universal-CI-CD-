const test = require("node:test");
const assert = require("node:assert/strict");
const modulePromise = import("../dist/github-check-run-outbox-context.js");

const record = {
  id: 9, jobId: "owner/repo:7:" + "a".repeat(40), eventType: "lease_expired",
  attempts: 1, claimToken: "claim-token",
  job: {
    id: "owner/repo:7:" + "a".repeat(40), repository: "owner/repo",
    pullRequestNumber: 7, headSha: "a".repeat(40), state: "failure",
    createdAt: "2026-12-12T12:00:00.000Z", updatedAt: "2026-12-12T12:01:00.000Z"
  }
};

function harness(options = {}) {
  const calls = [];
  const invalidated = [];
  const provider = {
    async getToken(id) { calls.push(["token", id]); return "short-lived-installation-token"; },
    invalidate(id) { invalidated.push(id); }
  };
  const client = {
    rest: {
      repos: {
        async get(input) {
          calls.push(["repo", input]);
          return { data: { id: options.repositoryId ?? 22, full_name: options.fullName ?? "owner/repo" } };
        }
      },
      pulls: {
        async get(input) {
          calls.push(["pull", input]);
          if (options.error) throw options.error;
          return { data: {
            number: options.number ?? 7,
            head: { sha: options.headSha ?? "a".repeat(40) }
          }};
        }
      }
    }
  };
  const resolverOptions = {
    tokenProvider: provider,
    async resolveInstallationId(repository) {
      calls.push(["installation", repository]);
      return options.installationId === undefined ? 11 : options.installationId;
    },
    createClient(token, installationId) {
      calls.push(["client", token, installationId]);
      return client;
    },
    now: () => new Date("2026-12-12T12:03:00.000Z")
  };
  return { calls, invalidated, provider, client, resolverOptions };
}

test("resolves installation, repository ID and live PR head using installation-authenticated API", async () => {
  const { GitHubCheckRunOutboxContextResolver } = await modulePromise;
  const h = harness();
  const resolver = new GitHubCheckRunOutboxContextResolver(h.resolverOptions);
  const context = await resolver.resolve(record);
  assert.deepEqual(context, {
    installationId: 11, repositoryId: 22, currentHeadSha: "a".repeat(40),
    now: "2026-12-12T12:03:00.000Z"
  });
  assert.deepEqual(h.calls.map(call => call[0]), ["installation", "token", "client", "repo", "pull"]);
  assert.equal(h.calls[3][1].owner, "owner");
  assert.equal(h.calls[4][1].pull_number, 7);
});

test("returns no context when installation is unavailable or repository identity mismatches", async () => {
  const { GitHubCheckRunOutboxContextResolver } = await modulePromise;
  const missing = harness({ installationId: undefined });
  missing.resolverOptions.resolveInstallationId = async () => undefined;
  assert.equal(await new GitHubCheckRunOutboxContextResolver(missing.resolverOptions).resolve(record), undefined);
  const mismatch = harness({ fullName: "other/repo" });
  assert.equal(await new GitHubCheckRunOutboxContextResolver(mismatch.resolverOptions).resolve(record), undefined);
});

test("returns no context for malformed or mismatched live pull request data", async () => {
  const { GitHubCheckRunOutboxContextResolver } = await modulePromise;
  for (const options of [{ number: 8 }, { headSha: "not-a-sha" }, { repositoryId: 0 }]) {
    const h = harness(options);
    assert.equal(await new GitHubCheckRunOutboxContextResolver(h.resolverOptions).resolve(record), undefined);
  }
});

test("invalidates installation token on 401 and propagates the failure", async () => {
  const { GitHubCheckRunOutboxContextResolver } = await modulePromise;
  const h = harness({ error: Object.assign(new Error("unauthorized"), { status: 401 }) });
  const resolver = new GitHubCheckRunOutboxContextResolver(h.resolverOptions);
  await assert.rejects(() => resolver.resolve(record), /unauthorized/);
  assert.deepEqual(h.invalidated, [11]);
});

test("rejects malformed repository and missing API capabilities", async () => {
  const { GitHubCheckRunOutboxContextResolver } = await modulePromise;
  const h = harness();
  const resolver = new GitHubCheckRunOutboxContextResolver(h.resolverOptions);
  await assert.rejects(() => resolver.resolve({
    ...record, job: { ...record.job, repository: "owner/repo/extra" }
  }), /owner\/repository/);
  const invalid = new GitHubCheckRunOutboxContextResolver({
    ...h.resolverOptions, createClient: () => ({})
  });
  await assert.rejects(() => invalid.resolve(record), /does not expose/);
});

test("rejects dot-segment and overlong repository identifiers before API access", async () => {
  const { GitHubCheckRunOutboxContextResolver } = await modulePromise;
  for (const repository of ["../repo", "owner/..", "./repo", "owner/.", "a".repeat(40) + "/repo", "owner/" + "r".repeat(101), "x".repeat(141)]) {
    const h = harness();
    const resolver = new GitHubCheckRunOutboxContextResolver(h.resolverOptions);
    await assert.rejects(() => resolver.resolve({
      ...record, job: { ...record.job, repository }
    }), /repository/);
    assert.deepEqual(h.calls, []);
  }
});
