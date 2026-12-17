const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const dockerfile = fs.readFileSync(
  path.resolve(__dirname, "../docker/node-runner/Dockerfile"), "utf8"
);
const buildScript = fs.readFileSync(
  path.resolve(__dirname, "../../../scripts/build-node-sandbox-image.ps1"), "utf8"
);

test("Node sandbox image requires a caller-supplied pinned base and runs non-root", () => {
  assert.match(dockerfile, /^ARG BASE_IMAGE/m);
  assert.match(dockerfile, /^FROM \$\{BASE_IMAGE\}$/m);
  assert.match(dockerfile, /USER 65532:65532/);
  assert.match(dockerfile, /HOME=\/tmp/);
  assert.doesNotMatch(dockerfile, /npm install|npm ci|apk add|curl |wget /i);
});

test("local image builder verifies a digest-pinned Alpine base and never pushes", () => {
  assert.match(buildScript, /@sha256:\[a-f0-9\]\{64\}/);
  assert.match(buildScript, /alpine@sha256:/);
  assert.match(buildScript, /docker image inspect/);
  assert.match(buildScript, /--pull=false/);
  assert.match(buildScript, /docker image inspect --format/);
  assert.match(buildScript, /No image was pushed/);
  assert.doesNotMatch(buildScript, /docker push/);
});
