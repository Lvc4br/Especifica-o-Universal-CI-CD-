const test = require("node:test");
const assert = require("node:assert/strict");
const lifecycle = import("../dist/check-run-lifecycle.js");

const sha = "a".repeat(40);
const job = (state, headSha = sha) => ({
  id: "repo:7:" + headSha,
  repository: "owner/repo",
  pullRequestNumber: 7,
  headSha,
  state,
  createdAt: "2026-11-29T10:00:00.000Z",
  updatedAt: "2026-11-29T10:00:00.000Z"
});
const input = (state, headSha = sha, currentHeadSha = sha) => ({
  job: job(state, headSha),
  currentHeadSha,
  now: "2026-11-29T10:01:00.000Z"
});

test("projects queued and running states without claiming execution happened", async () => {
  const { buildCheckRunLifecyclePayload } = await lifecycle;
  assert.equal(buildCheckRunLifecyclePayload(input("queued")).status, "queued");
  const running = buildCheckRunLifecyclePayload(input("running"));
  assert.equal(running.status, "in_progress");
  assert.match(running.output.summary, /does not imply/);
});

test("maps terminal job states to completed Check Run conclusions", async () => {
  const { buildCheckRunLifecyclePayload } = await lifecycle;
  for (const [state, conclusion] of [
    ["success", "success"],
    ["failure", "failure"],
    ["cancelled", "cancelled"]
  ]) {
    const payload = buildCheckRunLifecyclePayload(input(state));
    assert.equal(payload.status, "completed");
    assert.equal(payload.conclusion, conclusion);
    assert.equal(payload.completed_at, "2026-11-29T10:01:00.000Z");
  }
});

test("marks a superseded PR head as cancelled regardless of old job state", async () => {
  const { buildCheckRunLifecyclePayload } = await lifecycle;
  const payload = buildCheckRunLifecyclePayload(input("success", sha, "b".repeat(40)));
  assert.equal(payload.status, "completed");
  assert.equal(payload.conclusion, "cancelled");
  assert.equal(payload.output.title, "Superseded commit");
});

test("rejects malformed SHAs and timestamps", async () => {
  const { buildCheckRunLifecyclePayload } = await lifecycle;
  assert.throws(() => buildCheckRunLifecyclePayload({
    ...input("queued"),
    currentHeadSha: "main"
  }), /currentHeadSha/);
  assert.throws(() => buildCheckRunLifecyclePayload({
    ...input("queued"),
    now: "not-a-date"
  }), /timestamp/);
});

test("identifies completed Check Runs as terminal", async () => {
  const { isCheckRunTerminal } = await lifecycle;
  assert.equal(isCheckRunTerminal("completed"), true);
  assert.equal(isCheckRunTerminal("queued"), false);
  assert.equal(isCheckRunTerminal("in_progress"), false);
});
