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
Write-Output "Runner image built locally: $Tag"
Write-Output "Local image ID: $imageId"
Write-Warning "Local image build is not a registry publication. Push and record the registry digest through an authorized release process before Vercel Sandbox use."
