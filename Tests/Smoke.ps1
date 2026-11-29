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
    Assert-True ($version -match "0[.]5[.]0-dev") "version must report 0.5.0-dev"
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


    $upsRoot = Join-Path $tempRoot "ups-fixture"
    New-Item -ItemType Directory -Path $upsRoot | Out-Null
    $upsFile = Join-Path $upsRoot "pipeline.ups.json"
    $upsDocument = @{
        schemaVersion = "1.0"
        kind = "universal-pipeline"
        project = @{ name = "ups-smoke" }
        steps = @(
            @{ id = "python-lint"; name = "Lint"; adapter = "python-lint"; workingDirectory = "." },
            @{ id = "python-tests"; name = "Tests"; adapter = "python-tests"; dependsOn = @("python-lint"); timeoutSeconds = 120 }
        )
    }
    Set-Content -LiteralPath $upsFile -Value ($upsDocument | ConvertTo-Json -Depth 8) -Encoding utf8
    $upsOutput = & pwsh -NoProfile -File $scriptPath inspect-ups -ProjectPath $upsRoot -UpsPath "pipeline.ups.json" 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "inspect-ups must accept a valid UPS; output: $upsOutput"
    Assert-True ($upsOutput -match "somente leitura" -and $upsOutput -match "Execução realizada: não") "inspect-ups must declare read-only behavior"
    Assert-True ($upsOutput -match "python-lint" -and $upsOutput -match "python-tests") "inspect-ups must list configured adapters"
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $upsRoot ".cicd"))) "inspect-ups must not create project files"

    . (Join-Path $tempRoot "Modules/Engine/Ups.ps1")
    $sampleUps = Get-CicdUpsInspection -Path (Join-Path $repoRoot "Docs/examples/ups-python.json") -ProjectRoot $repoRoot
    Assert-True ($sampleUps.stepCount -eq 3 -and $sampleUps.projectName -eq "python-api") "repository UPS example must pass semantic inspection"

    $invalidUps = $upsDocument | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidUps.steps[1].dependsOn = @("missing-step")
    Set-Content -LiteralPath $upsFile -Value ($invalidUps | ConvertTo-Json -Depth 8) -Encoding utf8
    $dependencyRejected = $false
    try { Get-CicdUpsInspection -Path $upsFile -ProjectRoot $upsRoot | Out-Null } catch { $dependencyRejected = $_.Exception.Message -match "não existe" }
    Assert-True $dependencyRejected "UPS inspector must reject unknown dependencies"

    $invalidUps = $upsDocument | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidUps.steps[0].adapter = "run-any-command"
    Set-Content -LiteralPath $upsFile -Value ($invalidUps | ConvertTo-Json -Depth 8) -Encoding utf8
    $adapterRejected = $false
    try { Get-CicdUpsInspection -Path $upsFile -ProjectRoot $upsRoot | Out-Null } catch { $adapterRejected = $_.Exception.Message -match "allowlist" }
    Assert-True $adapterRejected "UPS inspector must reject arbitrary adapters"

    $invalidUps = $upsDocument | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidUps.steps[0].dependsOn = @("python-tests")
    $invalidUps.steps[1].dependsOn = @("python-lint")
    Set-Content -LiteralPath $upsFile -Value ($invalidUps | ConvertTo-Json -Depth 8) -Encoding utf8
    $cycleRejected = $false
    try { Get-CicdUpsInspection -Path $upsFile -ProjectRoot $upsRoot | Out-Null } catch { $cycleRejected = $_.Exception.Message -match "circular" }
    Assert-True $cycleRejected "UPS inspector must reject dependency cycles"


    $invalidUps = $upsDocument | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidUps.steps[1].id = "python-lint"
    Set-Content -LiteralPath $upsFile -Value ($invalidUps | ConvertTo-Json -Depth 8) -Encoding utf8
    $duplicateIdRejected = $false
    try { Get-CicdUpsInspection -Path $upsFile -ProjectRoot $upsRoot | Out-Null } catch { $duplicateIdRejected = $_.Exception.Message -match "duplicado" }
    Assert-True $duplicateIdRejected "UPS inspector must reject duplicate step IDs"

    $invalidUps = $upsDocument | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidUps.steps[0].workingDirectory = "../outside"
    Set-Content -LiteralPath $upsFile -Value ($invalidUps | ConvertTo-Json -Depth 8) -Encoding utf8
    $pathTraversalRejected = $false
    try { Get-CicdUpsInspection -Path $upsFile -ProjectRoot $upsRoot | Out-Null } catch { $pathTraversalRejected = $_.Exception.Message -match "relativo e permanecer dentro" }
    Assert-True $pathTraversalRejected "UPS inspector must reject parent-directory traversal"

    $invalidUps = $upsDocument | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidUps.steps[0].timeoutSeconds = 3601
    Set-Content -LiteralPath $upsFile -Value ($invalidUps | ConvertTo-Json -Depth 8) -Encoding utf8
    $timeoutRejected = $false
    try { Get-CicdUpsInspection -Path $upsFile -ProjectRoot $upsRoot | Out-Null } catch { $timeoutRejected = $_.Exception.Message -match "timeoutSeconds" }
    Assert-True $timeoutRejected "UPS inspector must reject timeouts above 3600 seconds"

    $invalidUps = $upsDocument | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidUps.steps[0].enabled = $false
    Set-Content -LiteralPath $upsFile -Value ($invalidUps | ConvertTo-Json -Depth 8) -Encoding utf8
    $disabledDependencyRejected = $false
    try { Get-CicdUpsInspection -Path $upsFile -ProjectRoot $upsRoot | Out-Null } catch { $disabledDependencyRejected = $_.Exception.Message -match "depende da etapa desabilitada" }
    Assert-True $disabledDependencyRejected "UPS inspector must reject enabled steps depending on disabled steps"

    $invalidUps = $upsDocument | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidUps.steps[0].name = ("x" * 121)
    Set-Content -LiteralPath $upsFile -Value ($invalidUps | ConvertTo-Json -Depth 8) -Encoding utf8
    $longNameRejected = $false
    try { Get-CicdUpsInspection -Path $upsFile -ProjectRoot $upsRoot | Out-Null } catch { $longNameRejected = $_.Exception.Message -match "no máximo 120" }
    Assert-True $longNameRejected "UPS inspector must enforce the schema step-name length limit"

    $invalidUps = $upsDocument | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidUps.project.name = "   "
    Set-Content -LiteralPath $upsFile -Value ($invalidUps | ConvertTo-Json -Depth 8) -Encoding utf8
    $blankProjectNameRejected = $false
    try { Get-CicdUpsInspection -Path $upsFile -ProjectRoot $upsRoot | Out-Null } catch { $blankProjectNameRejected = $_.Exception.Message -match "project.name é obrigatório" }
    Assert-True $blankProjectNameRejected "UPS inspector must reject whitespace-only project names"

    $invalidUps = $upsDocument | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidUps.steps[0].name = "   "
    Set-Content -LiteralPath $upsFile -Value ($invalidUps | ConvertTo-Json -Depth 8) -Encoding utf8
    $blankStepNameRejected = $false
    try { Get-CicdUpsInspection -Path $upsFile -ProjectRoot $upsRoot | Out-Null } catch { $blankStepNameRejected = $_.Exception.Message -match "name vazio" }
    Assert-True $blankStepNameRejected "UPS inspector must reject whitespace-only step names"

    $invalidUps = $upsDocument | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidUps.steps[0].unexpected = "not-allowed"
    Set-Content -LiteralPath $upsFile -Value ($invalidUps | ConvertTo-Json -Depth 8) -Encoding utf8
    $extraPropertyRejected = $false
    try { Get-CicdUpsInspection -Path $upsFile -ProjectRoot $upsRoot | Out-Null } catch { $extraPropertyRejected = $_.Exception.Message -match "propriedade não permitida" }
    Assert-True $extraPropertyRejected "UPS inspector must reject unknown step properties"

    $invalidUps = $upsDocument | ConvertTo-Json -Depth 8 | ConvertFrom-Json -AsHashtable
    $invalidUps.steps[0].enabled = "true"
    Set-Content -LiteralPath $upsFile -Value ($invalidUps | ConvertTo-Json -Depth 8) -Encoding utf8
    $invalidEnabledRejected = $false
    try { Get-CicdUpsInspection -Path $upsFile -ProjectRoot $upsRoot | Out-Null } catch { $invalidEnabledRejected = $_.Exception.Message -match "enabled deve ser booleano" }
    Assert-True $invalidEnabledRejected "UPS inspector must reject non-boolean enabled values"

    Write-Host "Smoke tests: PASSED"
} finally {
    if (Test-Path -LiteralPath $tempRoot) { Remove-Item -LiteralPath $tempRoot -Recurse -Force }
}
