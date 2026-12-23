[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$BaseImage,

    [Parameter(Mandatory = $true)]
    [ValidatePattern('^[a-z0-9][a-z0-9._/-]*:[a-zA-Z0-9._-]+$')]
    [string]$Tag
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ($BaseImage -notmatch '^mcr\.microsoft\.com/powershell@sha256:[a-f0-9]{64}$') {
    throw "BaseImage must be an immutable mcr.microsoft.com/powershell sha256 digest reference."
}

$docker = Get-Command docker -ErrorAction SilentlyContinue
if (-not $docker) { throw "Docker CLI is required to build the runner image." }

$repoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "../../.."))
$dockerfile = Join-Path $PSScriptRoot "Dockerfile"
foreach ($required in @("cicd.ps1", "Core", "Modules", "Schemas", "integrations/github-app/runner/uci-runner.ps1")) {
    if (-not (Test-Path -LiteralPath (Join-Path $repoRoot $required))) {
        throw "Required runner build input is missing: $required"
    }
}

$buildArgs = @(
    "build",
    "--pull",
    "--build-arg", "POWERSHELL_BASE_IMAGE=$BaseImage",
    "--tag", $Tag,
    "--file", $dockerfile,
    $repoRoot
)
& $docker.Source @buildArgs
if ($LASTEXITCODE -ne 0) {
    throw "Runner image build failed with exit code $LASTEXITCODE."
}

$imageId = (& $docker.Source image inspect --format '{{.Id}}' $Tag).Trim()
if ($LASTEXITCODE -ne 0 -or $imageId -notmatch '^sha256:[a-f0-9]{64}$') {
    throw "Docker did not return a valid immutable local image ID."
}
# Exercise the actual image-owned entrypoint without network access or host mounts.
# The disposable tmpfs is owned by the image's non-root UID and is destroyed with
# the container; no repository files or credentials are exposed to this smoke test.
$workspaceTmpfs = "/vercel/sandbox/workspace:rw,nosuid,nodev,noexec,size=32m,uid=10001,gid=10001,mode=0700"
$initArgs = @(
    "run", "--rm", "--network", "none",
    "--tmpfs", $workspaceTmpfs,
    "--entrypoint", "pwsh", $Tag,
    "-NoProfile", "-File", "/opt/uci/engine/cicd.ps1",
    "init", "-ProjectPath", "/vercel/sandbox/workspace"
)
$initOutput = & $docker.Source @initArgs 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) {
    throw "Runner image initialization smoke test failed: $initOutput"
}

$runnerArgs = @(
    "run", "--rm", "--network", "none",
    "--tmpfs", $workspaceTmpfs,
    $Tag,
    "execute", "-Capability", "lint",
    "-Workspace", "/vercel/sandbox/workspace",
    "-TimeoutMs", "5000"
)
$runnerOutput = & $docker.Source @runnerArgs 2>$null | Out-String
$runnerExitCode = $LASTEXITCODE
try {
    $runnerEnvelope = $runnerOutput | ConvertFrom-Json -ErrorAction Stop
} catch {
    throw "Runner image did not emit one valid JSON envelope: $runnerOutput"
}
if ($runnerExitCode -ne 1 -or
    $runnerEnvelope.schemaVersion -ne "1.0" -or
    $runnerEnvelope.capability -ne "lint" -or
    $runnerEnvelope.exitCode -ne 1 -or
    @($runnerEnvelope.diagnostics | Where-Object { $_.ruleId -eq "CAPABILITY_NOT_EXECUTED" -and $_.severity -eq "error" }).Count -ne 1) {
    throw "Runner image smoke test did not fail closed for an unconfigured capability."
}

Write-Output "Runner image built locally: $Tag"
Write-Output "Local image ID: $imageId"
Write-Output "Runner image entrypoint smoke test: PASSED (network disabled; tmpfs workspace)"
Write-Warning "Local image build is not a registry publication. Push and record the registry digest through an authorized release process before Vercel Sandbox use."
