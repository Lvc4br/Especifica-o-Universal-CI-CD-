const test = require("node:test");
const assert = require("node:assert/strict");
const retryModule = import("../dist/github-api-retry.js");

test("retries transient HTTP failures with bounded exponential delays", async () => {
  const { withGitHubApiRetry } = await retryModule;
  let attempts = 0;
  const delays = [];
  const result = await withGitHubApiRetry(async () => {
    attempts += 1;
    if (attempts < 3) throw Object.assign(new Error("temporary"), { status: 502 });
    return "ok";
  }, { baseDelayMs: 20, maxDelayMs: 100, sleep: async ms => delays.push(ms) });
  assert.equal(result, "ok");
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [20, 40]);
});

test("uses Retry-After and rate-limit reset headers", async () => {
  const { withGitHubApiRetry } = await retryModule;
  const delays = [];
  let attempts = 0;
  await withGitHubApiRetry(async () => {
    attempts += 1;
    if (attempts === 1) throw Object.assign(new Error("limited"), {
      status: 429, response: { headers: { "retry-after": "3" } }
    });
    return true;
  }, { maxDelayMs: 5_000, sleep: async ms => delays.push(ms) });
  assert.deepEqual(delays, [3_000]);

  attempts = 0;
  await withGitHubApiRetry(async () => {
    attempts += 1;
    if (attempts === 1) throw Object.assign(new Error("limited"), {
      status: 403, response: { headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "110" } }
    });
    return true;
  }, { now: () => 100_000, maxDelayMs: 20_000, sleep: async ms => delays.push(ms) });
  assert.equal(delays[1], 10_000);
});

test("retries known transient network errors", async () => {
  const { withGitHubApiRetry } = await retryModule;
  let attempts = 0;
  const result = await withGitHubApiRetry(async () => {
    attempts += 1;
    if (attempts === 1) throw Object.assign(new Error("socket"), { code: "ECONNRESET" });
    return "connected";
  }, { sleep: async () => {} });
  assert.equal(result, "connected");
});

test("does not retry permission errors or unknown network failures", async () => {
  const { withGitHubApiRetry } = await retryModule;
  let attempts = 0;
  const denied = Object.assign(new Error("forbidden"), { status: 403, response: { headers: {} } });
  await assert.rejects(() => withGitHubApiRetry(async () => {
    attempts += 1; throw denied;
  }, { sleep: async () => {} }), error => error === denied);
  assert.equal(attempts, 1);
});

test("rejects invalid retry configuration", async () => {
  const { withGitHubApiRetry } = await retryModule;
  await assert.rejects(() => withGitHubApiRetry(async () => "ok", { maxAttempts: 0 }), /maxAttempts/);
  await assert.rejects(() => withGitHubApiRetry(async () => "ok", { baseDelayMs: -1 }), /retry delays/);
});

test("rethrows the original failure after the attempt limit", async () => {
  const { withGitHubApiRetry } = await retryModule;
  const failure = Object.assign(new Error("still down"), { status: 503 });
  let attempts = 0;
  await assert.rejects(() => withGitHubApiRetry(async () => {
    attempts += 1; throw failure;
  }, { maxAttempts: 2, sleep: async () => {} }), error => error === failure);
  assert.equal(attempts, 2);
});


test("parses HTTP-date Retry-After values using the injected clock", async () => {
  const { withGitHubApiRetry } = await retryModule;
  const delays = [];
  let attempts = 0;
  const now = Date.parse("2026-12-17T12:00:00.000Z");
  const retryAt = new Date(now + 3_000).toUTCString();
  await withGitHubApiRetry(async () => {
    attempts += 1;
    if (attempts === 1) throw Object.assign(new Error("limited"), {
      status: 503, response: { headers: { "Retry-After": retryAt } }
    });
    return true;
  }, { now: () => now, maxDelayMs: 5_000, sleep: async ms => delays.push(ms) });
  assert.deepEqual(delays, [3_000]);
});

test("does not sleep or retry when Retry-After exceeds the configured delay budget", async () => {
  const { withGitHubApiRetry } = await retryModule;
  const failure = Object.assign(new Error("rate limited"), {
    status: 429, response: { headers: { "retry-after": "60" } }
  });
  let attempts = 0;
  const delays = [];
  await assert.rejects(() => withGitHubApiRetry(async () => {
    attempts += 1;
    throw failure;
  }, { maxDelayMs: 5_000, sleep: async ms => delays.push(ms) }), error => error === failure);
  assert.equal(attempts, 1);
  assert.deepEqual(delays, []);
});
