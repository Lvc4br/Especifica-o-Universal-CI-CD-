const test = require("node:test");
const assert = require("node:assert/strict");
const transportModule = import("../dist/github-check-run-http-transport.js");

const sha = "a".repeat(40);
const row = (overrides = {}) => ({
  id: 123,
  name: "Universal CI/CD",
  head_sha: sha,
  external_id: "universal-cicd:11:22:7:" + sha,
  status: "queued",
  output: { title: "Queued", summary: "Waiting" },
  ...overrides
});

function harness(pages = []) {
  const calls = [];
  const client = {
    rest: {
      checks: {
        async listForRef(args) {
          calls.push(["listForRef", args]);
          return { data: { check_runs: [] } };
        },
        async create(args) {
          calls.push(["create", args]);
          return { data: row(args) };
        },
        async get(args) {
          calls.push(["get", args]);
          return { data: row() };
        },
        async update(args) {
          calls.push(["update", args]);
          return { data: row(args) };
        }
      }
    },
    paginate: {
      async *iterator(method, args) {
        calls.push(["paginate", method, args]);
        for (const page of pages) yield { data: { check_runs: page } };
      }
    }
  };
  return { client, calls };
}

test("findByExternalId paginates all pages and matches the full correlation", async () => {
  const h = harness([
    [row({ external_id: "other" })],
    [row()]
  ]);
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  const found = await transport.findByExternalId({
    repository: "owner/repo",
    headSha: sha,
    name: "Universal CI/CD",
    externalId: row().external_id
  });
  assert.equal(found.id, 123);
  assert.equal(h.calls[0][0], "paginate");
  assert.deepEqual(h.calls[0][2], {
    owner: "owner", repo: "repo", ref: sha, per_page: 100
  });
});

test("findByExternalId returns undefined when no exact SHA and external ID match", async () => {
  const h = harness([[row({ head_sha: "b".repeat(40) })]]);
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  const found = await transport.findByExternalId({
    repository: "owner/repo",
    headSha: sha,
    name: "Universal CI/CD",
    externalId: row().external_id
  });
  assert.equal(found, undefined);
});

test("create maps the queued payload to the Checks API", async () => {
  const h = harness();
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  const result = await transport.create({
    repository: "owner/repo",
    payload: {
      name: "Universal CI/CD",
      head_sha: sha,
      status: "queued",
      external_id: row().external_id
    }
  });
  assert.equal(result.id, 123);
  assert.deepEqual(h.calls[0], ["create", {
    owner: "owner",
    repo: "repo",
    name: "Universal CI/CD",
    head_sha: sha,
    status: "queued",
    external_id: row().external_id
  }]);
});

test("getById and update use repository coordinates and Check Run ID", async () => {
  const h = harness();
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  await transport.getById({ repository: "owner/repo", checkRunId: 123 });
  await transport.update({
    repository: "owner/repo",
    checkRunId: 123,
    payload: {
      status: "completed",
      conclusion: "success",
      completed_at: "2026-11-29T10:00:00.000Z",
      output: { title: "Done", summary: "Success" }
    }
  });
  assert.deepEqual(h.calls[0], ["get", {
    owner: "owner", repo: "repo", check_run_id: 123
  }]);
  assert.deepEqual(h.calls[1], ["update", {
    owner: "owner",
    repo: "repo",
    check_run_id: 123,
    status: "completed",
    conclusion: "success",
    completed_at: "2026-11-29T10:00:00.000Z",
    output: { title: "Done", summary: "Success" }
  }]);
});

test("rejects malformed repository names and Check Run IDs", async () => {
  const h = harness();
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  await assert.rejects(
    () => transport.getById({ repository: "owner/repo/extra", checkRunId: 123 }),
    /owner\/repository/
  );
  await assert.rejects(
    () => transport.getById({ repository: "owner/repo", checkRunId: 0 }),
    /positive safe integer/
  );
});

test("rejects malformed GitHub response payloads", async () => {
  const h = harness();
  h.client.rest.checks.get = async () => ({
    data: row({ status: "completed", conclusion: null })
  });
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  await assert.rejects(
    () => transport.getById({ repository: "owner/repo", checkRunId: 123 }),
    /invalid completed Check Run conclusion/
  );
});

test("propagates GitHub API errors without hiding status metadata", async () => {
  const h = harness();
  const apiError = Object.assign(new Error("rate limit"), {
    status: 403,
    response: { headers: { "retry-after": "30" } }
  });
  h.client.rest.checks.get = async () => { throw apiError; };
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  await assert.rejects(
    () => transport.getById({ repository: "owner/repo", checkRunId: 123 }),
    error => error === apiError && error.status === 403
  );
});
