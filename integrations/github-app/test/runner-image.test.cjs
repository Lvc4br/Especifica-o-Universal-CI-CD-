const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const dockerfile = fs.readFileSync(path.join(root, "integrations/github-app/runner/Dockerfile"), "utf8");
const buildScript = fs.readFileSync(path.join(root, "integrations/github-app/runner/build-runner-image.ps1"), "utf8");

test("runner image requires an immutable official PowerShell base digest", () => {
  assert.ok(dockerfile.includes("mcr\\.microsoft\\.com/powershell@sha256:[a-f0-9]{64}"));
  assert.ok(buildScript.includes("mcr\\.microsoft\\.com/powershell@sha256:[a-f0-9]{64}"));
  assert.match(dockerfile, /^ARG POWERSHELL_BASE_IMAGE\s*$/m,
    "Dockerfile must not silently default to a mutable base-image tag");
  assert.doesNotMatch(dockerfile, /^ARG POWERSHELL_BASE_IMAGE=.*$/m,
    "base image must be supplied explicitly by the digest-pinned build command");
});

test("runner image contains trusted engine inputs and a fixed non-root entrypoint", () => {
  for (const expected of [
    "COPY cicd.ps1 ./cicd.ps1",
    "COPY Core ./Core",
    "COPY Modules ./Modules",
    "COPY Schemas ./Schemas",
    "COPY integrations/github-app/runner/uci-runner.ps1 /opt/uci/bin/uci-runner",
    'ENTRYPOINT ["/opt/uci/bin/uci-runner"]',
    "USER 10001:10001",
    "chmod -R a-w /opt/uci/engine"
  ]) assert.ok(dockerfile.includes(expected), "missing Dockerfile contract: " + expected);
});

test("runner build script builds locally but never publishes credentials or pushes images", () => {
  assert.match(buildScript, /docker\.Source @buildArgs/);
  assert.doesNotMatch(buildScript, /docker\.Source push|\bpush\s+\$Tag/i);
});

test("runner build script performs an offline non-root entrypoint smoke test", () => {
  assert.match(buildScript, /--network", "none"/);
  assert.match(buildScript, /--tmpfs/);
  assert.match(buildScript, /uid=10001,gid=10001/);
  assert.match(buildScript, /CAPABILITY_NOT_EXECUTED/);
  assert.match(buildScript, /ConvertFrom-Json/);
  assert.match(buildScript, /Runner image entrypoint smoke test: PASSED/);
});
