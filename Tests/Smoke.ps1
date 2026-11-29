[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$tempRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("universal-cicd-smoke-" + [guid]::NewGuid().ToString("N"))
function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "ASSERTION FAILED: $Message" }
}
try {
    New-Item -ItemType Directory -Path $tempRoot | Out-Null
    Copy-Item -LiteralPath (Join-Path $repoRoot "cicd.ps1") -Destination $tempRoot
    foreach ($folder in @("Core", "Modules")) {
        Copy-Item -LiteralPath (Join-Path $repoRoot $folder) -Destination $tempRoot -Recurse
    }
    $scriptPath = Join-Path $tempRoot "cicd.ps1"
    $version = & pwsh -NoProfile -File $scriptPath version -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($version -match "0[.]5[.]0-dev") "version must report 0.5.0-dev; actual output: $version"
    & pwsh -NoProfile -File $scriptPath init -ProjectPath $tempRoot
    $configPath = Join-Path $tempRoot ".cicd/config.json"
    Assert-True (Test-Path -LiteralPath $configPath) "init must create config"
    $validation = & pwsh -NoProfile -File $scriptPath validate-config -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($validation -match "Configuração válida") "default config must validate"
    Set-Content -LiteralPath $configPath -Value '{"sentinel":"preserve-me"}' -Encoding utf8
    & pwsh -NoProfile -File $scriptPath init -ProjectPath $tempRoot
    Assert-True ((Get-Content -LiteralPath $configPath -Raw) -match "preserve-me") "init must preserve existing config"
    $null = & pwsh -NoProfile -File $scriptPath validate-config -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -ne 0) "invalid config must fail validation"
    $validConfig = @{
        schemaVersion = "1.0"
        project = @{ name = "smoke"; root = "." }
        runtime = @{ powershell = "7.2+" }
        detection = @{ enabled = $true; excludeDirectories = @(".git", ".cicd", "node_modules") }
        pipeline = @{ check = $true; test = $true; build = $true; security = $false; delivery = $false }
    }
    Set-Content -LiteralPath $configPath -Value ($validConfig | ConvertTo-Json -Depth 5) -Encoding utf8
    Set-Content -LiteralPath (Join-Path $tempRoot "sample.py") -Value "print('smoke')" -Encoding utf8
    Set-Content -LiteralPath (Join-Path $tempRoot "go.mod") -Value "module fixture" -Encoding utf8
    Set-Content -LiteralPath (Join-Path $tempRoot "main.go") -Value "package main" -Encoding utf8
    Set-Content -LiteralPath (Join-Path $tempRoot "Cargo.toml") -Value "[package]" -Encoding utf8
    Set-Content -LiteralPath (Join-Path $tempRoot "main.rs") -Value "fn main() {}" -Encoding utf8
    Set-Content -LiteralPath (Join-Path $tempRoot "Example.cs") -Value "public class Example {}" -Encoding utf8
    Set-Content -LiteralPath (Join-Path $tempRoot "pom.xml") -Value "<project></project>" -Encoding utf8
    $detection = & pwsh -NoProfile -File $scriptPath detect -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($detection -match "Python") "detect must identify Python"
    Assert-True ($detection -match "sample[.]py") "detect must print evidence"
    $planOutput = & pwsh -NoProfile -File $scriptPath plan -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "plan command must exit successfully; output: $planOutput" 
    Assert-True ($planOutput -match "Execução realizada: não") "plan must state no execution occurred; output: $planOutput"
    $planPath = Join-Path $tempRoot ".cicd/plans/latest-plan.json"
    Assert-True (Test-Path -LiteralPath $planPath) "plan must persist JSON"
    $plan = Get-Content -LiteralPath $planPath -Raw | ConvertFrom-Json
    Assert-True (-not $plan.execution.performed) "plan execution flag must remain false"
    Assert-True ($plan.steps.Count -ge 15) "plan must include language-specific check/test/build stages"
    foreach ($stageId in @("go-vet", "go-tests", "go-build", "rust-format", "rust-tests", "rust-build", "dotnet-format", "dotnet-tests", "dotnet-build", "java-check", "java-tests", "java-build")) {
        Assert-True (@($plan.steps | Where-Object { $_.id -eq $stageId }).Count -eq 1) "plan must include adapter stage"
    }
    Assert-True ($plan.planVersion -eq "0.5.0-dev") "plan must report current version"
    Assert-True (@($plan.steps | Where-Object { $_.executed }).Count -eq 0) "no step may be executed by planner"
    Assert-True (@($plan.steps | Where-Object { $_.id -eq "python-tests" }).Count -eq 1) "python test stage must be represented"
    $status = & pwsh -NoProfile -File $scriptPath status -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($status -match "Plano: encontrado") "status must report generated plan"

    $externalProject = Join-Path $tempRoot "external-project"
    New-Item -ItemType Directory -Path $externalProject | Out-Null
    & pwsh -NoProfile -File $scriptPath init -ProjectPath $externalProject
    Set-Content -LiteralPath (Join-Path $externalProject "go.mod") -Value "module externalfixture" -Encoding utf8
    Set-Content -LiteralPath (Join-Path $externalProject "main.go") -Value "package main" -Encoding utf8
    $externalPlan = & pwsh -NoProfile -File $scriptPath plan -ProjectPath $externalProject 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "CLI must plan an external project directory"
    Assert-True (Test-Path -LiteralPath (Join-Path $externalProject ".cicd/plans/latest-plan.json")) "external project plan must be saved in target directory"
    $externalPlanJson = Get-Content -LiteralPath (Join-Path $externalProject ".cicd/plans/latest-plan.json") -Raw | ConvertFrom-Json
    Assert-True ($externalPlanJson.technologies -contains "Go") "external project detection must use target directory"

    $adapterProject = Join-Path $tempRoot "adapter-project"
    New-Item -ItemType Directory -Path $adapterProject | Out-Null
    & pwsh -NoProfile -File $scriptPath init -ProjectPath $adapterProject
    $adapterConfigPath = Join-Path $adapterProject ".cicd/config.json"
    $adapterConfig = Get-Content -LiteralPath $adapterConfigPath -Raw | ConvertFrom-Json
    $adapterConfig.pipeline.check = $true
    $adapterConfig.pipeline.test = $true
    $adapterConfig.pipeline.build = $true
    $adapterConfig | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $adapterConfigPath -Encoding utf8
    Set-Content -LiteralPath (Join-Path $adapterProject "pyproject.toml") -Value "[build-system]
requires = ['setuptools']
build-backend = 'setuptools.build_meta'" -Encoding utf8
    Set-Content -LiteralPath (Join-Path $adapterProject "sample.py") -Value "def add(a, b): return a + b" -Encoding utf8
    Set-Content -LiteralPath (Join-Path $adapterProject "package.json") -Value '{"scripts":{"test":"node --test"}}' -Encoding utf8
    Set-Content -LiteralPath (Join-Path $adapterProject "index.js") -Value "module.exports = {}" -Encoding utf8
    $null = & pwsh -NoProfile -File $scriptPath plan -ProjectPath $adapterProject 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "adapter fixture plan must succeed"
    $adapterPlan = Get-Content -LiteralPath (Join-Path $adapterProject ".cicd/plans/latest-plan.json") -Raw | ConvertFrom-Json
    Assert-True (@($adapterPlan.steps | Where-Object { $_.id -eq "python-build" -and $_.status -in @("PLANNED", "BLOCKED") }).Count -eq 1) "Python package build must be planned when build-system exists"
    Assert-True (@($adapterPlan.steps | Where-Object { $_.id -eq "js-tests" -and $_.status -in @("PLANNED", "BLOCKED") }).Count -eq 1) "declared npm test script must be planned"
    Assert-True (@($adapterPlan.steps | Where-Object { $_.id -eq "js-lint" -and $_.status -eq "NOT_APPLICABLE" }).Count -eq 1) "missing npm lint script must be NOT_APPLICABLE"
    Assert-True (@($adapterPlan.steps | Where-Object { $_.id -eq "js-build" -and $_.status -eq "NOT_APPLICABLE" }).Count -eq 1) "missing npm build script must be NOT_APPLICABLE"

    . (Join-Path $tempRoot "Core/Result.ps1")
    $result = New-CicdResult -Id "unit" -Name "Unit result" -Status "FAILED" -Summary "expected failure"
    Assert-True ($result.status -eq "FAILED") "result contract must preserve status"
    Assert-True ((Get-CicdExitCode -Results @($result)) -eq 1) "failed result maps to exit code 1"
    $blockedResult = New-CicdResult -Id "blocked" -Name "Missing tool" -Status "BLOCKED"
    Assert-True ((Get-CicdExitCode -Results @($blockedResult)) -eq 3) "blocked result must not look successful"

    . (Join-Path $tempRoot "Core/Process.ps1")
    . (Join-Path $tempRoot "Modules/Adapters/Registry.ps1")
    . (Join-Path $tempRoot "Modules/Engine/Executor.ps1")
    $pwsh = Join-Path $PSHOME $(if ($IsWindows) { "pwsh.exe" } else { "pwsh" })
    $successScript = Join-Path $tempRoot "process-success.ps1"
    Set-Content -LiteralPath $successScript -Value 'Write-Output "runner-ok"; exit 0' -Encoding utf8
    $processOk = Invoke-CicdProcess -Executable $pwsh -Arguments @("-NoProfile", "-File", $successScript) -WorkingDirectory $tempRoot -TimeoutSeconds 15
    Assert-True (-not $processOk.timedOut) "process runner must not time out a short process"
    Assert-True ($processOk.exitCode -eq 0) "process runner must capture exit code 0"
    Assert-True ($processOk.stdout -match "runner-ok") "process runner must capture stdout"
    Assert-True ($processOk.durationMs -ge 0) "process runner must record duration"

    $failureScript = Join-Path $tempRoot "process-failure.ps1"
    Set-Content -LiteralPath $failureScript -Value 'Write-Error "expected-error"; exit 7' -Encoding utf8
    $processFail = Invoke-CicdProcess -Executable $pwsh -Arguments @("-NoProfile", "-File", $failureScript) -WorkingDirectory $tempRoot -TimeoutSeconds 15
    Assert-True ($processFail.exitCode -ne 0) "process runner must preserve non-zero exit codes"
    Assert-True (-not [string]::IsNullOrEmpty($processFail.stderr)) "process runner must capture stderr"

    $timeoutScript = Join-Path $tempRoot "process-timeout.ps1"
    Set-Content -LiteralPath $timeoutScript -Value 'Start-Sleep -Seconds 5' -Encoding utf8
    $processTimeout = Invoke-CicdProcess -Executable $pwsh -Arguments @("-NoProfile", "-File", $timeoutScript) -WorkingDirectory $tempRoot -TimeoutSeconds 1
    Assert-True ($processTimeout.timedOut) "process runner must enforce timeout"

    $redacted = Protect-CicdOutput -Text "token=supersecret authorization: Bearer abcdefghijklmnop"
    Assert-True ($redacted -notmatch "supersecret|abcdefghijklmnop") "report output must redact common secrets"
    Assert-True ((Get-CicdAdapter -StepId "python-tests" -ProjectRoot $tempRoot).tool -eq "pytest") "known adapter must resolve from fixed allowlist"
    Assert-True ((Get-CicdAdapter -StepId "go-tests" -ProjectRoot $tempRoot).arguments -join " " -eq "test ./...") "Go test adapter must use canonical test command"
    Assert-True ((Get-CicdAdapter -StepId "rust-tests" -ProjectRoot $tempRoot).arguments -join " " -eq "test --workspace") "Rust test adapter must target workspace"
    Assert-True ((Get-CicdAdapter -StepId "dotnet-tests" -ProjectRoot $tempRoot).arguments -join " " -eq "test") ".NET test adapter must use dotnet test"
    Assert-True ((Get-CicdAdapter -StepId "java-tests" -ProjectRoot $tempRoot).tool -eq "mvn") "Java adapter must select Maven from pom.xml"
    Assert-True ($null -eq (Get-CicdAdapter -StepId "arbitrary-command" -ProjectRoot $tempRoot)) "unknown command must not resolve to an adapter"

    $upsPath = Join-Path $tempRoot ".cicd/pipeline.ups.json"
    $upsFixture = @{
        schemaVersion = "1.0"
        kind = "universal-pipeline"
        project = @{ name = "smoke-python" }
        steps = @(
            @{ id = "python-lint"; name = "Ruff lint"; adapter = "python-lint"; workingDirectory = "." },
            @{ id = "python-tests"; name = "Pytest"; adapter = "python-tests"; dependsOn = @("python-lint"); workingDirectory = "." }
        )
    }
    $upsFixture | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $upsPath -Encoding utf8
    $upsInspection = & pwsh -NoProfile -File $scriptPath inspect-ups -ProjectPath $tempRoot -UpsPath $upsPath 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "inspect-ups must accept a valid UPS v1 document; output: $upsInspection"
    Assert-True ($upsInspection -match "somente leitura") "inspect-ups must explicitly report read-only mode"
    Assert-True ($upsInspection -match "Execução realizada: não") "inspect-ups must confirm no execution"
    Assert-True ($upsInspection -match "Ruff lint") "inspect-ups must list declared steps"

    # Relative UPS paths must resolve from ProjectPath even when the engine process runs elsewhere.
    $relativeUpsInspection = & pwsh -NoProfile -File $scriptPath inspect-ups -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "inspect-ups must resolve its default relative UPS path from ProjectPath; output: $relativeUpsInspection"


    # run-ups without approval must remain a pure simulation and must not create a run report.
    $reportsDirectory = Join-Path $tempRoot ".cicd/reports"
    $reportsBefore = if (Test-Path -LiteralPath $reportsDirectory) { @(Get-ChildItem -LiteralPath $reportsDirectory -File).Count } else { 0 }
    $upsSimulation = & pwsh -NoProfile -File $scriptPath run-ups -ProjectPath $tempRoot -UpsPath $upsPath 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "run-ups without approval must simulate successfully; output: $upsSimulation"
    Assert-True ($upsSimulation -match "Modo de simulação") "run-ups must state that approval is required"
    Assert-True ($upsSimulation -match "Execução realizada: não") "run-ups simulation must confirm no execution"
    $reportsAfter = if (Test-Path -LiteralPath $reportsDirectory) { @(Get-ChildItem -LiteralPath $reportsDirectory -File).Count } else { 0 }
    Assert-True ($reportsAfter -eq $reportsBefore) "simulation must not write execution reports"

    # Exercise the approved path with a controlled local PowerShell test double, never a real project tool.
    . (Join-Path $tempRoot "Modules/Engine/Ups.ps1")
    $script:mockAdapterOrder = [System.Collections.Generic.List[string]]::new()
    function Get-CicdAdapter {
        param([Parameter(Mandatory)][string]$StepId, [Parameter(Mandatory)][string]$ProjectRoot)
        $script:mockAdapterOrder.Add($StepId)
        $commandText = if ($StepId -eq "python-lint") { 'Write-Output "adapter-lint-ok"; exit 0' } else { 'Write-Output "adapter-tests-ok"; exit 0' }
        return [pscustomobject]@{ tool = $pwsh; arguments = @("-NoProfile", "-Command", $commandText) }
    }
    $approvedUps = @{
        schemaVersion = "1.0"
        kind = "universal-pipeline"
        project = @{ name = "smoke-approved" }
        steps = @(
            @{ id = "python-tests"; name = "Pytest"; adapter = "python-tests"; dependsOn = @("python-lint"); workingDirectory = "." },
            @{ id = "python-lint"; name = "Ruff lint"; adapter = "python-lint"; workingDirectory = "." }
        )
    }
    $approvedUps | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $upsPath -Encoding utf8
    $approvedExecution = Invoke-CicdUpsPipeline -ProjectRoot $tempRoot -UpsPath $upsPath -Approve -TimeoutSeconds 15
    Assert-True ($approvedExecution.approved -and $approvedExecution.performed) "explicit approval must enter the controlled UPS execution path"
    Assert-True (($script:mockAdapterOrder -join ",") -eq "python-lint,python-tests") "UPS execution must respect dependency order"
    Assert-True (@($approvedExecution.results | Where-Object { $_.status -eq "PASSED" }).Count -eq 2) "mocked adapter steps must pass"
    Assert-True (Test-Path -LiteralPath $approvedExecution.reportPath) "approved UPS execution must write a report"
    $approvedReport = Get-Content -LiteralPath $approvedExecution.reportPath -Raw | ConvertFrom-Json
    Assert-True ($approvedReport.approved -and $approvedReport.performed) "report must record explicit approval and performed execution"
    $approvedFileHash = (Get-FileHash -LiteralPath $upsPath -Algorithm SHA256).Hash.ToLowerInvariant()
    Assert-True ($approvedReport.pipelineSha256 -eq $approvedFileHash) "report must bind the executed run to the exact UPS content hash"

    $script:mockAdapterOrder.Clear()
    $failedUps = @{
        schemaVersion = "1.0"
        kind = "universal-pipeline"
        project = @{ name = "smoke-dependency-failure" }
        steps = @(
            @{ id = "python-lint"; name = "Ruff lint"; adapter = "python-lint"; workingDirectory = "." },
            @{ id = "python-tests"; name = "Pytest"; adapter = "python-tests"; dependsOn = @("python-lint"); workingDirectory = "." }
        )
    }
    $failedUps | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $upsPath -Encoding utf8
    function Get-CicdAdapter {
        param([Parameter(Mandatory)][string]$StepId, [Parameter(Mandatory)][string]$ProjectRoot)
        $script:mockAdapterOrder.Add($StepId)
        $commandText = if ($StepId -eq "python-lint") { 'Write-Output "expected-failure"; exit 7' } else { 'Write-Output "must-not-run"; exit 0' }
        return [pscustomobject]@{ tool = $pwsh; arguments = @("-NoProfile", "-Command", $commandText) }
    }
    $failedExecution = Invoke-CicdUpsPipeline -ProjectRoot $tempRoot -UpsPath $upsPath -Approve -TimeoutSeconds 15
    Assert-True (@($failedExecution.results | Where-Object { $_.status -eq "FAILED" }).Count -eq 1) "failed adapter must be recorded as FAILED"
    Assert-True (@($failedExecution.results | Where-Object { $_.status -eq "BLOCKED" }).Count -eq 1) "dependent adapter must be BLOCKED after failure"
    Assert-True (($script:mockAdapterOrder -join ",") -eq "python-lint") "blocked dependent adapter must never be started"


    # run-ups without approval must remain a pure simulation and must not create a run report.
    $reportsDirectory = Join-Path $tempRoot ".cicd/reports"
    $reportsBefore = if (Test-Path -LiteralPath $reportsDirectory) { @(Get-ChildItem -LiteralPath $reportsDirectory -File).Count } else { 0 }
    $upsSimulation = & pwsh -NoProfile -File $scriptPath run-ups -ProjectPath $tempRoot -UpsPath $upsPath 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "run-ups without approval must simulate successfully; output: $upsSimulation"
    Assert-True ($upsSimulation -match "Modo de simulação") "run-ups must state that approval is required"
    Assert-True ($upsSimulation -match "Execução realizada: não") "run-ups simulation must confirm no execution"
    $reportsAfter = if (Test-Path -LiteralPath $reportsDirectory) { @(Get-ChildItem -LiteralPath $reportsDirectory -File).Count } else { 0 }
    Assert-True ($reportsAfter -eq $reportsBefore) "simulation must not write execution reports"

    # Exercise the approved path with a controlled local PowerShell test double, never a real project tool.
    . (Join-Path $tempRoot "Modules/Engine/Ups.ps1")
    $script:mockAdapterOrder = [System.Collections.Generic.List[string]]::new()
    function Get-CicdAdapter {
        param([Parameter(Mandatory)][string]$StepId, [Parameter(Mandatory)][string]$ProjectRoot)
        $script:mockAdapterOrder.Add($StepId)
        $commandText = if ($StepId -eq "python-lint") { 'Write-Output "adapter-lint-ok"; exit 0' } else { 'Write-Output "adapter-tests-ok"; exit 0' }
        return [pscustomobject]@{ tool = $pwsh; arguments = @("-NoProfile", "-Command", $commandText) }
    }
    $approvedUps = @{
        schemaVersion = "1.0"
        kind = "universal-pipeline"
        project = @{ name = "smoke-approved" }
        steps = @(
            @{ id = "python-tests"; name = "Pytest"; adapter = "python-tests"; dependsOn = @("python-lint"); workingDirectory = "." },
            @{ id = "python-lint"; name = "Ruff lint"; adapter = "python-lint"; workingDirectory = "." }
        )
    }
    $approvedUps | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $upsPath -Encoding utf8
    $approvedExecution = Invoke-CicdUpsPipeline -ProjectRoot $tempRoot -UpsPath $upsPath -Approve -TimeoutSeconds 15
    Assert-True ($approvedExecution.approved -and $approvedExecution.performed) "explicit approval must enter the controlled UPS execution path"
    Assert-True (($script:mockAdapterOrder -join ",") -eq "python-lint,python-tests") "UPS execution must respect dependency order"
    Assert-True (@($approvedExecution.results | Where-Object { $_.status -eq "PASSED" }).Count -eq 2) "mocked adapter steps must pass"
    Assert-True (Test-Path -LiteralPath $approvedExecution.reportPath) "approved UPS execution must write a report"
    $approvedReport = Get-Content -LiteralPath $approvedExecution.reportPath -Raw | ConvertFrom-Json
    Assert-True ($approvedReport.approved -and $approvedReport.performed) "report must record explicit approval and performed execution"

    $script:mockAdapterOrder.Clear()
    $failedUps = @{
        schemaVersion = "1.0"
        kind = "universal-pipeline"
        project = @{ name = "smoke-dependency-failure" }
        steps = @(
            @{ id = "python-lint"; name = "Ruff lint"; adapter = "python-lint"; workingDirectory = "." },
            @{ id = "python-tests"; name = "Pytest"; adapter = "python-tests"; dependsOn = @("python-lint"); workingDirectory = "." }
        )
    }
    $failedUps | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $upsPath -Encoding utf8
    function Get-CicdAdapter {
        param([Parameter(Mandatory)][string]$StepId, [Parameter(Mandatory)][string]$ProjectRoot)
        $script:mockAdapterOrder.Add($StepId)
        $commandText = if ($StepId -eq "python-lint") { 'Write-Output "expected-failure"; exit 7' } else { 'Write-Output "must-not-run"; exit 0' }
        return [pscustomobject]@{ tool = $pwsh; arguments = @("-NoProfile", "-Command", $commandText) }
    }
    $failedExecution = Invoke-CicdUpsPipeline -ProjectRoot $tempRoot -UpsPath $upsPath -Approve -TimeoutSeconds 15
    Assert-True (@($failedExecution.results | Where-Object { $_.status -eq "FAILED" }).Count -eq 1) "failed adapter must be recorded as FAILED"
    Assert-True (@($failedExecution.results | Where-Object { $_.status -eq "BLOCKED" }).Count -eq 1) "dependent adapter must be BLOCKED after failure"
    Assert-True (($script:mockAdapterOrder -join ",") -eq "python-lint") "blocked dependent adapter must never be started"


    # Approval is bound to the exact pipeline bytes; edits after the review must abort before adapter resolution.
    $script:mockAdapterOrder.Clear()
    $approvedDigest = (Get-FileHash -LiteralPath $upsPath -Algorithm SHA256).Hash
    $changedUps = @{
        schemaVersion = "1.0"
        kind = "universal-pipeline"
        project = @{ name = "changed-after-approval" }
        steps = @(@{ id = "python-lint"; name = "Ruff lint"; adapter = "python-lint"; workingDirectory = "." })
    }
    $changedUps | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $upsPath -Encoding utf8
    $staleApprovalRejected = $false
    try {
        $null = Invoke-CicdUpsPipeline -ProjectRoot $tempRoot -UpsPath $upsPath -Approve -ExpectedSha256 $approvedDigest -TimeoutSeconds 15
    } catch {
        $staleApprovalRejected = $_.Exception.Message -match "alterado após a aprovação"
    }
    Assert-True $staleApprovalRejected "pipeline content changed after review must invalidate approval"
    Assert-True ($script:mockAdapterOrder.Count -eq 0) "stale approval must be rejected before adapter resolution or execution"

    # A working-directory symlink/junction must not escape the physical project root.
    $outsideDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ("universal-cicd-ups-outside-" + [guid]::NewGuid().ToString("N"))
    $linkedDirectory = Join-Path $tempRoot "linked-outside"
    New-Item -ItemType Directory -Path $outsideDirectory -Force | Out-Null
    try {
        New-Item -ItemType SymbolicLink -Path $linkedDirectory -Target $outsideDirectory -ErrorAction Stop | Out-Null
        $linkedUps = @{
            schemaVersion = "1.0"
            kind = "universal-pipeline"
            project = @{ name = "smoke-python" }
            steps = @(
                @{ id = "python-lint"; name = "Ruff lint"; adapter = "python-lint"; workingDirectory = "linked-outside" }
            )
        }
        $linkedUps | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $upsPath -Encoding utf8
        $null = & pwsh -NoProfile -File $scriptPath inspect-ups -ProjectPath $tempRoot 2>&1 | Out-String
        Assert-True ($LASTEXITCODE -ne 0) "inspect-ups must reject a working directory symlink that escapes the project root"
    } catch {
        # PowerShell localizes exception messages; classify the error instead of matching English text.
        $permissionDenied = (
            $_.CategoryInfo.Category -eq [System.Management.Automation.ErrorCategory]::PermissionDenied -or
            $_.Exception -is [System.UnauthorizedAccessException] -or
            $_.Exception -is [System.Security.SecurityException]
        )
        if ($permissionDenied) {
            Write-Warning "Symlink security smoke test skipped: the current account or environment does not permit creating symbolic links."
        } else {
            throw
        }
    } finally {
        if (Test-Path -LiteralPath $linkedDirectory) { Remove-Item -LiteralPath $linkedDirectory -Force }
        if (Test-Path -LiteralPath $outsideDirectory) { Remove-Item -LiteralPath $outsideDirectory -Recurse -Force }
    }

    $oversizedUps = @{
        schemaVersion = "1.0"
        kind = "universal-pipeline"
        project = @{ name = "smoke-python" }
        steps = @(
            1..501 | ForEach-Object {
                $stepId = "step-" + $_.ToString("000")
                @{ id = $stepId; name = "Step $_"; adapter = "python-lint" }
            }
        )
    }
    $oversizedUps | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $upsPath -Encoding utf8
    $null = & pwsh -NoProfile -File $scriptPath inspect-ups -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -ne 0) "inspect-ups must reject pipelines with more than 500 steps"

    $invalidUps = @{
        schemaVersion = "1.0"
        kind = "universal-pipeline"
        project = @{ name = "smoke-python" }
        steps = @(
            @{ id = "python-lint"; name = "Ruff lint"; adapter = "python-lint"; dependsOn = @("python-tests") },
            @{ id = "python-tests"; name = "Pytest"; adapter = "python-tests"; dependsOn = @("python-lint") }
        )
    }
    $invalidUps | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $upsPath -Encoding utf8
    $null = & pwsh -NoProfile -File $scriptPath inspect-ups -ProjectPath $tempRoot -UpsPath $upsPath 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -ne 0) "inspect-ups must reject cyclic dependencies"

    Write-Host "Smoke tests: PASSED"
} finally {
    if (Test-Path -LiteralPath $tempRoot) { Remove-Item -LiteralPath $tempRoot -Recurse -Force }
}