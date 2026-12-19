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
          return { data: { check_runs: pages[args.page - 1] || [] } };
        },
        async create(args) {
          calls.push(["create", args]);
          return { data: row(args) };
        },
        async get(args) {
          calls.push(["get", args]);
          return { data: row() };
        },
        async listAnnotations(args) {
          calls.push(["listAnnotations", args]);
          return { data: [] };
        },
        async update(args) {
          calls.push(["update", args]);
          return { data: row(args) };
        }
      }
    }
  };
  return { client, calls };
}

test("findByExternalId scans every page and matches full correlation", async () => {
  const h = harness([Array.from({ length: 100 }, (_, i) => row({ id: i + 1, external_id: "other" })), [row()]]);
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  const found = await transport.findByExternalId({
    repository: "owner/repo", headSha: sha, name: "Universal CI/CD", externalId: row().external_id
  });
  assert.equal(found.id, 123);
  assert.deepEqual(h.calls.map(call => call[1].page), [1, 2]);
  assert.equal(h.calls[0][1].per_page, 100);
});

test("findByExternalId rejects duplicate exact correlations across pages", async () => {
  const duplicate = row({ id: 999 });
  const h = harness([
    Array.from({ length: 100 }, (_, i) => i === 0 ? row() : row({ id: i + 1, external_id: "other" })),
    [duplicate]
  ]);
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  await assert.rejects(() => transport.findByExternalId({
    repository: "owner/repo", headSha: sha, name: "Universal CI/CD", externalId: row().external_id
  }), /Multiple GitHub Check Runs share the same publication correlation/);
  assert.deepEqual(h.calls.map(call => call[1].page), [1, 2]);
});

test("findByExternalId returns undefined when no exact SHA and external ID match", async () => {
  const h = harness([[row({ head_sha: "b".repeat(40) })]]);
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  const found = await transport.findByExternalId({
    repository: "owner/repo", headSha: sha, name: "Universal CI/CD", externalId: row().external_id
  });
  assert.equal(found, undefined);
});

test("create maps the queued payload and does not retry ambiguous POST failures", async () => {
  const h = harness();
  let attempts = 0;
  h.client.rest.checks.create = async () => {
    attempts += 1;
    throw Object.assign(new Error("response lost"), { status: 503 });
  };
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client, {
    maxAttempts: 3, sleep: async () => {}
  });
  await assert.rejects(() => transport.create({
    repository: "owner/repo",
    payload: { name: "Universal CI/CD", head_sha: sha, status: "queued", external_id: row().external_id }
  }), /response lost/);
  assert.equal(attempts, 1);
});

test("getById retries transient errors and preserves the successful response", async () => {
  const h = harness();
  let attempts = 0;
  const delays = [];
  h.client.rest.checks.get = async args => {
    attempts += 1;
    if (attempts < 3) throw Object.assign(new Error("temporary"), { status: 503 });
    return { data: row() };
  };
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client, {
    baseDelayMs: 10, maxDelayMs: 100, sleep: async ms => delays.push(ms)
  });
  const result = await transport.getById({ repository: "owner/repo", checkRunId: 123 });
  assert.equal(result.id, 123);
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [10, 20]);
});

test("getById does not retry permission-denied 403 responses", async () => {
  const h = harness();
  let attempts = 0;
  h.client.rest.checks.get = async () => {
    attempts += 1;
    throw Object.assign(new Error("forbidden"), { status: 403, response: { headers: {} } });
  };
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client, { sleep: async () => {} });
  await assert.rejects(() => transport.getById({ repository: "owner/repo", checkRunId: 123 }), /forbidden/);
  assert.equal(attempts, 1);
});

test("retries rate-limited 403 only after the supplied Retry-After delay", async () => {
  const h = harness();
  let attempts = 0;
  const delays = [];
  h.client.rest.checks.get = async () => {
    attempts += 1;
    if (attempts === 1) {
      throw Object.assign(new Error("secondary rate limit"), {
        status: 403, response: { headers: { "retry-after": "2" } }
      });
    }
    return { data: row() };
  };
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client, {
    maxDelayMs: 5_000, sleep: async ms => delays.push(ms)
  });
  await transport.getById({ repository: "owner/repo", checkRunId: 123 });
  assert.deepEqual(delays, [2_000]);
  assert.equal(attempts, 2);
});

test("does not retry earlier than Retry-After when the requested delay exceeds policy bound", async () => {
  const h = harness();
  let attempts = 0;
  h.client.rest.checks.get = async () => {
    attempts += 1;
    throw Object.assign(new Error("rate limit"), {
      status: 429, response: { headers: { "retry-after": "60" } }
    });
  };
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client, {
    maxDelayMs: 5_000, sleep: async () => {}
  });
  await assert.rejects(() => transport.getById({ repository: "owner/repo", checkRunId: 123 }), /rate limit/);
  assert.equal(attempts, 1);
});

test("getById and update use repository coordinates and Check Run ID", async () => {
  const h = harness();
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  await transport.getById({ repository: "owner/repo", checkRunId: 123 });
  await transport.update({
    repository: "owner/repo", checkRunId: 123,
    payload: {
      status: "completed", conclusion: "success", completed_at: "2026-11-29T10:00:00.000Z",
      output: { title: "Done", summary: "Success" }
    }
  });
  assert.deepEqual(h.calls[0], ["get", { owner: "owner", repo: "repo", check_run_id: 123 }]);
  assert.deepEqual(h.calls[1], ["listAnnotations", {
    owner: "owner", repo: "repo", check_run_id: 123, per_page: 100, page: 1
  }]);
  const update = h.calls.find(call => call[0] === "update");
  assert.deepEqual(update, ["update", {
    owner: "owner", repo: "repo", check_run_id: 123, status: "completed",
    conclusion: "success", completed_at: "2026-11-29T10:00:00.000Z",
    output: { title: "Done", summary: "Success" }
  }]);
});

test("rejects malformed repository names and Check Run IDs", async () => {
  const h = harness();
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  await assert.rejects(() => transport.getById({ repository: "owner/repo/extra", checkRunId: 123 }), /owner\/repository/);
  await assert.rejects(() => transport.getById({ repository: "owner/repo", checkRunId: 0 }), /positive safe integer/);
});

test("rejects malformed GitHub response payloads", async () => {
  const h = harness();
  h.client.rest.checks.get = async () => ({ data: row({ status: "completed", conclusion: null }) });
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  await assert.rejects(() => transport.getById({ repository: "owner/repo", checkRunId: 123 }), /invalid completed Check Run conclusion/);
});


test("preserves Check Run annotations returned by GitHub", async () => {
  const annotations = [{
    path: "src/app.py",
    start_line: 8,
    end_line: 8,
    annotation_level: "warning",
    title: "STYLE001",
    message: "Review this expression."
  }];
  const h = harness();
  h.client.rest.checks.get = async () => ({ data: row({
    status: "completed",
    conclusion: "failure",
    output: { title: "Quality Gate", summary: "One finding.", annotations }
  }) });
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  const result = await transport.getById({ repository: "owner/repo", checkRunId: 123 });
  assert.deepEqual(result.output.annotations, annotations);
});

test("rejects malformed Check Run annotations instead of silently discarding them", async () => {
  const h = harness();
  h.client.rest.checks.get = async () => ({ data: row({
    status: "completed",
    conclusion: "failure",
    output: { title: "Quality Gate", summary: "One finding.", annotations: [{ path: "../escape" }] }
  }) });
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  await assert.rejects(
    () => transport.getById({ repository: "owner/repo", checkRunId: 123 }),
    /malformed Check Run annotation/
  );
});


test("loads complete paginated annotations for an existing Check Run", async () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => ({
    path: "src/file-" + index + ".ts",
    start_line: 1,
    end_line: 1,
    annotation_level: "notice",
    title: "RULE",
    message: "Finding " + index
  }));
  const secondPage = [{
    path: "src/final.ts",
    start_line: 4,
    end_line: 4,
    annotation_level: "warning",
    title: "FINAL",
    message: "Last finding"
  }];
  const h = harness();
  h.client.rest.checks.listAnnotations = async args => {
    h.calls.push(["listAnnotations", args]);
    return { data: args.page === 1 ? firstPage : secondPage };
  };
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  const result = await transport.getById({ repository: "owner/repo", checkRunId: 123 });
  assert.equal(result.output.annotations.length, 101);
  assert.deepEqual(h.calls.filter(call => call[0] === "listAnnotations").map(call => call[1].page), [1, 2]);
});

test("loads annotations after update before confirming publication", async () => {
  const h = harness();
  const annotations = [{
    path: "src/app.py",
    start_line: 3,
    end_line: 3,
    annotation_level: "failure",
    title: "BLOCK",
    message: "Blocking finding"
  }];
  h.client.rest.checks.listAnnotations = async args => {
    h.calls.push(["listAnnotations", args]);
    return { data: annotations };
  };
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  const result = await transport.update({
    repository: "owner/repo",
    checkRunId: 123,
    payload: {
      status: "completed",
      conclusion: "failure",
      output: { title: "Blocked", summary: "One blocking finding.", annotations }
    }
  });
  assert.deepEqual(result.output.annotations, annotations);
  assert.ok(h.calls.findIndex(call => call[0] === "update") < h.calls.findIndex(call => call[0] === "listAnnotations"));
});

test("rejects malformed annotations returned by the dedicated GitHub endpoint", async () => {
  const h = harness();
  h.client.rest.checks.listAnnotations = async () => ({
    data: [{ path: "../outside", start_line: 0, end_line: 0, annotation_level: "invalid", title: "", message: "" }]
  });
  const { GitHubCheckRunHttpTransport } = await transportModule;
  const transport = new GitHubCheckRunHttpTransport(h.client);
  await assert.rejects(
    () => transport.getById({ repository: "owner/repo", checkRunId: 123 }),
    /malformed Check Run annotation/
  );
});
