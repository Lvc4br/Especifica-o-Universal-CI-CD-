const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { DockerSandboxProvider } = require("../out/dockerSandboxProvider.js");
const digest = "a".repeat(64);
function fixture() {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "uci-v2-workspace-"));
  const snapshotRoot = fs.mkdtempSync(path.join(os.tmpdir(), "uci-v2-snapshot-"));
  fs.mkdirSync(path.join(snapshotRoot, "src"));
  fs.writeFileSync(path.join(snapshotRoot, "src", "index.ts"), "export {}");
  return { workspace, snapshotRoot };
}
function request(workspace) {
  return {
    protocolVersion:"2",requestId:"req-v2-docker",createdAt:"2026-11-29T20:00:00Z",
    workspace:{canonicalUri:pathToFileURL(workspace).toString(),identityDigest:digest},
    source:{format:"universal-workflow-graph",version:"1",documentDigest:digest,jobId:"build",stepId:"compile"},
    adapter:{id:"node-build",version:"1.0.0",catalogDigest:digest},
    invocation:{executableId:"node-build",args:["--version"],workingDirectory:"src",environmentKeys:[]},
    action:["tool-execution"],limits:{timeoutMs:30000,maxStdoutBytes:1024,maxStderrBytes:1024,maxProcesses:2},
    policyRevision:"policy-v2",
    snapshot:{protocolVersion:"1",snapshotId:"123e4567-e89b-42d3-a456-426614174000",manifestDigest:"b".repeat(64),fileCount:1,totalBytes:9}
  };
}
function fakeRunner() {
  const calls=[];
  return {calls,async run(executable,args,options) {
    calls.push({executable,args:[...args],options});
    return {exitCode:0,stdoutBytes:0,stderrBytes:0,stdoutPreview:"",stderrPreview:"",timedOut:false,stdoutLimitExceeded:false,stderrLimitExceeded:false};
  }};
}
function provider(runner) {
  return new DockerSandboxProvider({
    runtimeImage:"ghcr.io/universal-cicd/runner@sha256:"+"c".repeat(64),
    adapters:{"node-build":{version:"1.0.0",entrypoint:"/usr/bin/node"}},
    appVersion:"0.9.2",createReceiptId:()=>"receipt-v2",runner
  });
}
function lease(directory, overrides={}) {
  let verified=0;
  const manifest={
    protocolVersion:"1",snapshotId:"123e4567-e89b-42d3-a456-426614174000",
    files:[{path:"src/index.ts",size:9,sha256:"d".repeat(64)}],
    totalBytes:9,digest:"b".repeat(64)
  };
  return {
    directory,manifest:{...manifest,...overrides},
    async verify(){verified+=1;},
    async finish(){},async fail(){},
    verified(){return verified;}
  };
}

test("V2 Docker adapter mounts only the snapshot and retains the heuristic secret-access gate", async () => {
  const {workspace,snapshotRoot}=fixture();
  const runner=fakeRunner();
  try {
    const instance=provider(runner);
    const snapshotProvider=instance.createSnapshotBoundProvider();
    assert.equal(instance.capabilities.secretAccess,"workspace-files-readable");
    assert.equal(snapshotProvider.capabilities.secretAccess,"workspace-files-readable");
    const snapshot=lease(snapshotRoot);
    const result=await snapshotProvider.execute({request:request(workspace),grantId:"grant-v2",snapshot});
    const run=runner.calls[0];
    const mount=run.args[run.args.indexOf("--mount")+1];
    assert.match(mount, /^type=bind,source=.+,target=\/workspace,readonly$/);
    const mountedSource = mount.slice("type=bind,source=".length, mount.indexOf(",target="));
    assert.equal(path.resolve(mountedSource).toLowerCase(), fs.realpathSync.native(snapshotRoot).toLowerCase());
    assert.ok(!mount.includes(workspace));
    assert.ok(run.args.includes("/workspace/src"));
    assert.equal(result.outcome,"succeeded");
    assert.equal(snapshot.verified(),1);
    assert.equal(runner.calls.length,2);
  } finally {
    fs.rmSync(workspace,{recursive:true,force:true});
    fs.rmSync(snapshotRoot,{recursive:true,force:true});
  }
});

test("V2 Docker adapter rejects mismatched snapshot metadata before invoking Docker", async () => {
  const {workspace,snapshotRoot}=fixture();
  const runner=fakeRunner();
  try {
    const instance=provider(runner).createSnapshotBoundProvider();
    await assert.rejects(() => instance.execute({
      request:request(workspace),grantId:"grant-v2",
      snapshot:lease(snapshotRoot,{digest:"f".repeat(64)})
    }),/metadata does not match/);
    assert.equal(runner.calls.length,0);
  } finally {
    fs.rmSync(workspace,{recursive:true,force:true});
    fs.rmSync(snapshotRoot,{recursive:true,force:true});
  }
});

test("V2 Docker adapter verifies snapshot integrity immediately before container start", async () => {
  const {workspace,snapshotRoot}=fixture();
  const runner=fakeRunner();
  const snapshot=lease(snapshotRoot);
  snapshot.verify=async()=>{throw new Error("snapshot tampered");};
  try {
    const instance=provider(runner).createSnapshotBoundProvider();
    await assert.rejects(() => instance.execute({request:request(workspace),grantId:"grant-v2",snapshot}),/snapshot tampered/);
    assert.equal(runner.calls.length,0);
  } finally {
    fs.rmSync(workspace,{recursive:true,force:true});
    fs.rmSync(snapshotRoot,{recursive:true,force:true});
  }
});
