[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$BaseImage,

    [Parameter()]
    [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._:/-]*$')]
    [string]$Tag = "universal-cicd/node-runner:local"
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

if ($BaseImage -notmatch '^[A-Za-z0-9][A-Za-z0-9._/:@-]*@sha256:[a-f0-9]{64}$' -or
    $BaseImage -notmatch 'alpine@sha256:') {
    throw "BaseImage must be a Node Alpine image pinned by @sha256:<64 hex>."
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "Docker CLI was not found. Install Docker Desktop/Engine first."
}

& docker image inspect $BaseImage *> $null
if ($LASTEXITCODE -ne 0) {
    throw "The exact base image is not available locally. Pull it first: docker pull $BaseImage"
}

$dockerfile = Join-Path $PSScriptRoot "..\integrations\vscode\docker\node-runner\Dockerfile"
$dockerfile = [System.IO.Path]::GetFullPath($dockerfile)
if (-not (Test-Path -LiteralPath $dockerfile -PathType Leaf)) {
    throw "Sandbox Dockerfile was not found: $dockerfile"
}
$context = Split-Path -Parent $dockerfile

& docker build --pull=false --build-arg "BASE_IMAGE=$BaseImage" --tag $Tag --file $dockerfile $context
if ($LASTEXITCODE -ne 0) {
    throw "Docker sandbox image build failed with exit code $LASTEXITCODE."
}

$imageId = (& docker image inspect --format '{{.Id}}' $Tag).Trim()
if ($LASTEXITCODE -ne 0 -or $imageId -notmatch '^sha256:[a-f0-9]{64}$') {
    throw "Docker did not return a valid immutable local image ID."
}

Write-Output "Sandbox image built locally. No image was pushed."
Write-Output "Set universalCicd.execution.runtimeImage to: $imageId"
