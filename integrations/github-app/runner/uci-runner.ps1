#!/usr/bin/pwsh
[CmdletBinding()]
param(
    [Parameter(Position = 0, Mandatory = $true)]
    [ValidateSet("execute")]
    [string]$Action,

    [Parameter(Mandatory = $true)]
    [ValidateSet("lint", "code-analysis", "build", "test", "security")]
    [string]$Capability,

    [Parameter(Mandatory = $true)]
    [string]$Workspace,

    [Parameter(Mandatory = $true)]
    [ValidateRange(1, 86400000)]
    [long]$TimeoutMs
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

try {
    if ($MyInvocation.UnboundArguments.Count -gt 0) {
        throw "Unexpected positional arguments are not accepted."
    }
    if (-not $Workspace.StartsWith("/") -or $Workspace -eq "/" -or
        $Workspace.EndsWith("/") -or $Workspace.Contains([string][char]92) -or
        $Workspace.Contains([string][char]0) -or $Workspace -match "[\x00-\x1f\x7f]") {
        throw "Workspace must be a canonical absolute POSIX path."
    }
    $segments = $Workspace.Split("/")
    if ($segments[0] -ne "" -or
        @($segments | Select-Object -Skip 1 | Where-Object { $_ -in @("", ".", "..") }).Count -gt 0) {
        throw "Workspace path contains an unsafe segment."
    }
    $workspacePath = [System.IO.Path]::GetFullPath($Workspace)
    if ($workspacePath -ne $Workspace -or -not (Test-Path -LiteralPath $workspacePath -PathType Container)) {
        throw "Workspace directory is missing or not canonical."
    }
    $workspaceItem = Get-Item -LiteralPath $workspacePath -Force
    if (($workspaceItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "Workspace root cannot be a symlink or reparse point."
    }

    $enginePath = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "../engine/cicd.ps1"))
    if (-not (Test-Path -LiteralPath $enginePath -PathType Leaf)) {
        throw "Trusted Universal CI/CD engine is missing from the runner image."
    }
    $engineItem = Get-Item -LiteralPath $enginePath -Force
    if (($engineItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw "Trusted engine entrypoint cannot be a symlink or reparse point."
    }

    $timeoutSeconds = [int][Math]::Ceiling($TimeoutMs / 1000.0)
    if ($timeoutSeconds -lt 1 -or $timeoutSeconds -gt 86400) {
        throw "Capability timeout is outside the supported range."
    }

    $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = "/usr/bin/pwsh"
    $startInfo.WorkingDirectory = $workspacePath
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    foreach ($argument in @(
        "-NoLogo", "-NoProfile", "-NonInteractive",
        "-File", $enginePath,
        "execute-capability",
        "-Capability", $Capability,
        "-ProjectPath", $workspacePath,
        "-Approve",
        "-TimeoutSeconds", [string]$timeoutSeconds,
        "-OutputFormat", "Json"
    )) {
        [void]$startInfo.ArgumentList.Add([string]$argument)
    }

    # A guest must never receive control-plane or reusable worker credentials.
    $allowedEnvironment = @(
        "PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL",
        "TERM", "USER", "LOGNAME", "PSModulePath", "DOTNET_ROOT"
    )
    foreach ($name in @($startInfo.Environment.Keys)) {
        if ($name -notin $allowedEnvironment) {
            [void]$startInfo.Environment.Remove($name)
        }
    }
    $startInfo.Environment["POWERSHELL_TELEMETRY_OPTOUT"] = "1"
    $startInfo.Environment["DOTNET_CLI_TELEMETRY_OPTOUT"] = "1"

    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $startInfo
    try {
        if (-not $process.Start()) { throw "Could not start the trusted CI/CD engine." }
        if (-not $process.WaitForExit([int]$TimeoutMs)) {
            try { $process.Kill($true) } catch { try { $process.Kill() } catch {} }
            $process.WaitForExit()
            exit 124
        }
        exit ([int]$process.ExitCode)
    } finally {
        $process.Dispose()
    }
} catch {
    [Console]::Error.WriteLine("uci-runner: " + $_.Exception.Message)
    exit 1
}
