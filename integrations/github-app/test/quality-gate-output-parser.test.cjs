const test = require("node:test");
const assert = require("node:assert/strict");
const { executionPolicyDigest } = require("../dist/execution-grant.js");
const { createTrustedQualityGateArtifactBuilder } = require("../dist/quality-gate-output-parser.js");
const { validateTrustedQualityGateArtifact } = require("../dist/quality-gate-artifact.js");

const sha = "a".repeat(40);
const policy = {
  profile: "strict",
  qualityGate: { schemaVersion: "1.0", blockOn: ["error"], failOnInvalidDiagnostics: true }
};
const job = {
  id: "owner/repo:7:" + sha,
  repository: "owner/repo",
  pullRequestNumber: 7,
  headSha: sha,
  leaseOwner: "worker-a",
  leaseGeneration: 3
};
function dispatched(overrides = {}) {
  return {
    job,
    grant: {
      workerId: "worker-a", jobId: job.id, repository: job.repository,
      pullRequestNumber: 7, headSha: sha, leaseGeneration: 3,
      grantId: "b".repeat(32), policySha256: executionPolicyDigest(policy),
      allowedCapabilities: ["lint"]
    },
    grantToken: "unused",
    serverTimeAnchor: { serverNow: "2026-12-13T12:00:00.000Z", monotonicNow: 1 },
    ...overrides
  };
}
function outcome(stdout, exitCode = 0, overrides = {}) {
  const envelope = {
    schemaVersion: "1.0", capability: "lint", exitCode,
    diagnostics: stdout === undefined ? [] : stdout
  };
  return {
    status: "success",
    result: {
      status: "completed",
      grant: dispatched().grant,
      result: {
        exitCode, startedAt: "2026-12-13T12:00:00.000Z",
        completedAt: "2026-12-13T12:00:01.000Z",
        executionId: "sandbox-123",
        capabilityOutputs: [{
          capability: "lint", exitCode,
          stdout: overrides.raw ?? JSON.stringify(envelope),
          stderr: ""
        }]
      }
    }
  };
}
function diagnostic(severity = "warning") {
  return {
    schemaVersion: "1.0", capability: "lint", ruleId: "LINT_FIXTURE",
    severity, message: "Fixture finding", file: "src/index.ts", line: 4, tool: "fixture"
  };
}
function builder(now = () => Date.parse("2026-12-13T12:00:02.000Z")) {
  return createTrustedQualityGateArtifactBuilder({ executionPolicy: policy, now });
}

test("parses trusted runner JSON and evaluates the signed policy on the host", async () => {
  const build = builder();
  const artifact = await build({ grant: dispatched().grant, job, outcome: outcome([]) });
  assert.equal(artifact.gate.validPolicy, true);
  assert.equal(artifact.gate.passed, true);
  assert.deepEqual(artifact.diagnostics, []);
  assert.equal(validateTrustedQualityGateArtifact(artifact, { job, terminalState: "success" }).valid, true);
});

test("blocks guest diagnostics according to the signed host policy", async () => {
  const build = builder();
  const artifact = await build({ grant: dispatched().grant, job, outcome: outcome([diagnostic("error")]) });
  assert.equal(artifact.gate.passed, false);
  assert.equal(artifact.gate.blockingFindings.length, 1);
  assert.equal(validateTrustedQualityGateArtifact(artifact, { job, terminalState: "failure" }).valid, true);
});

test("turns malformed guest JSON into a host-generated blocking diagnostic", async () => {
  const build = builder();
  const result = outcome([]);
  result.result.result.capabilityOutputs[0].stdout = "{malformed";
  const artifact = await build({ grant: dispatched().grant, job, outcome: result });
  assert.equal(artifact.gate.passed, false);
  assert.equal(artifact.diagnostics[0].ruleId, "CAPABILITY_OUTPUT_INVALID_JSON");
});

test("fails closed when the runner omits a signed capability output", async () => {
  const build = builder();
  const result = outcome([]);
  result.result.result.capabilityOutputs = [];
  const artifact = await build({ grant: dispatched().grant, job, outcome: result });
  assert.equal(artifact.gate.passed, false);
  assert.equal(artifact.diagnostics[0].ruleId, "CAPABILITY_OUTPUT_MISSING");
});

test("rejects a policy that differs from the digest bound into the grant", async () => {
  const build = createTrustedQualityGateArtifactBuilder({
    executionPolicy: { ...policy, qualityGate: { ...policy.qualityGate, blockOn: ["warning"] } },
    now: () => Date.parse("2026-12-13T12:00:02.000Z")
  });
  await assert.rejects(
    () => build({ grant: dispatched().grant, job, outcome: outcome([]) }),
    /does not match the signed execution grant/
  );
});

test("rejects capability output with an envelope exit code mismatch", async () => {
  const build = builder();
  const result = outcome([]);
  result.result.result.capabilityOutputs[0].stdout = JSON.stringify({
    schemaVersion: "1.0", capability: "lint", exitCode: 1, diagnostics: []
  });
  const artifact = await build({ grant: dispatched().grant, job, outcome: result });
  assert.equal(artifact.gate.passed, false);
  assert.equal(artifact.diagnostics[0].ruleId, "CAPABILITY_OUTPUT_INVALID_ENVELOPE");
});

test("fails closed when a successful runner omits a later signed capability", async () => {
  const twoCapabilityDispatch = dispatched();
  twoCapabilityDispatch.grant.allowedCapabilities = ["lint", "test"];
  const build = builder();
  const artifact = await build({
    grant: twoCapabilityDispatch.grant,
    job,
    outcome: outcome([])
  });
  assert.equal(artifact.gate.passed, false);
  assert.ok(artifact.diagnostics.some(item => item.ruleId === "CAPABILITY_OUTPUT_INCOMPLETE"));
});

test("validates the signed Quality Gate policy before returning a builder", () => {
  assert.throws(() => createTrustedQualityGateArtifactBuilder({
    executionPolicy: { profile: "strict" }
  }), /qualityGate policy object/);
  assert.throws(() => createTrustedQualityGateArtifactBuilder({
    executionPolicy: {
      qualityGate: { schemaVersion: "1.0", blockOn: [], failOnInvalidDiagnostics: true }
    }
  }), /signed Quality Gate policy is invalid/);
});

test("snapshots the trusted policy so caller mutation cannot change evaluation", async () => {
  const mutablePolicy = JSON.parse(JSON.stringify(policy));
  const build = createTrustedQualityGateArtifactBuilder({
    executionPolicy: mutablePolicy,
    now: () => Date.parse("2026-12-13T12:00:02.000Z")
  });
  mutablePolicy.qualityGate.blockOn = ["warning"];
  const artifact = await build({ grant: dispatched().grant, job, outcome: outcome([diagnostic("warning")]) });
  assert.equal(artifact.gate.passed, true);
});

test("rejects guest-provided suppressions even when their expiry is in the future", async () => {
  const build = builder();
  const finding = {
    ...diagnostic("error"),
    suppression: { reason: "guest claims approved", expiresAt: "2099-01-01T00:00:00.000Z" }
  };
  const artifact = await build({ grant: dispatched().grant, job, outcome: outcome([finding]) });
  assert.equal(artifact.gate.passed, false);
  assert.equal(artifact.gate.suppressedCount, 0);
  assert.ok(artifact.diagnostics.some(item => item.ruleId === "CAPABILITY_DIAGNOSTIC_SUPPRESSION_UNTRUSTED"));
});

test("does not publish provider exception messages that may contain credentials", async () => {
  const build = builder();
  const artifact = await build({
    grant: dispatched().grant,
    job,
    outcome: {
      status: "failure",
      error: Object.assign(new Error("Bearer secret-token and signed-url?token=private"), { name: "SandboxProviderError" })
    }
  });
  assert.equal(artifact.gate.passed, false);
  assert.match(artifact.diagnostics[0].message, /SandboxProviderError/);
  assert.doesNotMatch(artifact.diagnostics[0].message, /secret-token|signed-url|private/);
});

test("reports aggregate output overflow separately from malformed JSON", async () => {
  const twoCapabilityDispatch = dispatched();
  twoCapabilityDispatch.grant.allowedCapabilities = ["lint", "test"];
  const envelope = JSON.stringify({
    schemaVersion: "1.0", capability: "lint", exitCode: 0, diagnostics: []
  });
  const padded = envelope + " ".repeat(2_100_000);
  const result = outcome([]);
  result.result.result.exitCode = 0;
  result.result.result.capabilityOutputs = [
    { capability: "lint", exitCode: 0, stdout: padded, stderr: "" },
    { capability: "test", exitCode: 0, stdout: padded, stderr: "" }
  ];
  const artifact = await builder()({
    grant: twoCapabilityDispatch.grant,
    job,
    outcome: result
  });
  assert.equal(artifact.gate.passed, false);
  assert.ok(artifact.diagnostics.some(item => item.ruleId === "CAPABILITY_OUTPUT_LIMIT_EXCEEDED"));
  assert.ok(!artifact.diagnostics.some(item => item.ruleId === "CAPABILITY_OUTPUT_INVALID_JSON"));
});
