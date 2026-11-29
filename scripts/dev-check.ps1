[CmdletBinding()]
param(
    [switch]$SkipPull
)

$ErrorActionPreference = "Stop"
$ExpectedBranch = "feat/execution-authorization-protocol-v1"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path

function Invoke-CheckedCommand {
    param(
        [Parameter(Mandatory = $true)][string]$File,
        [Parameter(Mandatory = $true)][string[]]$Arguments,
        [Parameter(Mandatory = $true)][string]$FailureMessage
    )

    & $File @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$FailureMessage (exit code: $LASTEXITCODE)"
    }
}

Push-Location $RepoRoot
try {
    $CurrentBranch = (git branch --show-current).Trim()
    if ($LASTEXITCODE -ne 0) {
        throw "Não foi possível identificar a branch Git."
    }

    if ($CurrentBranch -ne $ExpectedBranch) {
        throw "Branch incorreta: '$CurrentBranch'. Este check espera '$ExpectedBranch'. Nenhum arquivo foi alterado."
    }

    if (-not $SkipPull) {
        Invoke-CheckedCommand -File "git" -Arguments @("pull", "--ff-only", "origin", $ExpectedBranch) -FailureMessage "Falha ao atualizar a branch"
    }

    Invoke-CheckedCommand -File "npm" -Arguments @("install") -FailureMessage "Falha ao instalar dependências"

    Invoke-CheckedCommand -File "npm" -Arguments @("test", "--workspace=universal-cicd-vscode") -FailureMessage "Falha nos testes da extensão VS Code"

    Write-Host ""
    Write-Host "DEV CHECK APROVADO: atualização, dependências, build e testes concluídos." -ForegroundColor Green
}
finally {
    Pop-Location
}
