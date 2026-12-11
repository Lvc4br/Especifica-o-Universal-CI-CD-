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
    # Parse every PowerShell source file before invoking the CLI. This makes parser
    # failures actionable instead of surfacing only as a generic -File invocation error.
    $parseErrors = @()
    foreach ($sourceFile in Get-ChildItem -LiteralPath $repoRoot -Filter "*.ps1" -File -Recurse) {
        $tokens = $null
        $errors = $null
        [void][System.Management.Automation.Language.Parser]::ParseFile($sourceFile.FullName, [ref]$tokens, [ref]$errors)
        foreach ($parseError in @($errors)) {
            $parseErrors += "{0}:{1}:{2}: {3}" -f $sourceFile.FullName, $parseError.Extent.StartLineNumber, $parseError.Extent.StartColumnNumber, $parseError.Message
        }
    }
    Assert-True ($parseErrors.Count -eq 0) ("PowerShell source must parse without errors: " + ($parseErrors -join " | "))

    New-Item -ItemType Directory -Path $tempRoot | Out-Null
    Copy-Item -LiteralPath (Join-Path $repoRoot "cicd.ps1") -Destination $tempRoot
    foreach ($folder in @("Core", "Modules", "Schemas")) {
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
    $lintOutput = & pwsh -NoProfile -File $scriptPath lint -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "lint planning must exit successfully; output: $lintOutput"
    Assert-True ($lintOutput -match "capability: lint") "lint command must identify its focused quality workflow"
    Assert-True ($lintOutput -match "Execução realizada: não") "lint must not execute tools without explicit approval"
    Assert-True ($lintOutput -match "Go vet|Python static checks|Rust format check") "lint must expose detected static-check adapters"
    Assert-True ($lintOutput -notmatch "Python tests|Python package build|JavaScript/TypeScript tests|JavaScript/TypeScript build") "lint must exclude test and build stages"
    $capabilityLintOutput = & pwsh -NoProfile -File $scriptPath execute-capability -Capability lint -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "capability-scoped lint plan must exit successfully; output: $capabilityLintOutput"
    Assert-True ($capabilityLintOutput -match "capability: lint") "capability executor must identify the selected capability"
    Assert-True ($capabilityLintOutput -match "Execução realizada: não") "capability executor must remain plan-only without -Approve"
    Assert-True ($capabilityLintOutput -notmatch "Python tests|Python package build|JavaScript/TypeScript tests|JavaScript/TypeScript build") "capability-scoped lint must exclude test/build capabilities"
    $capabilityAnalysisOutput = & pwsh -NoProfile -File $scriptPath execute-capability -Capability code-analysis -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "code-analysis capability plan must exit successfully; output: $capabilityAnalysisOutput"
    Assert-True ($capabilityAnalysisOutput -match "capability: code-analysis") "capability executor must isolate code-analysis"
    Assert-True ($capabilityAnalysisOutput -notmatch "Python static checks|Ruff") "code-analysis must exclude lint capability"
    $invalidCapabilityOutput = & pwsh -NoProfile -File $scriptPath execute-capability -Capability delivery -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -ne 0) "delivery must not be accepted as a worker execution capability"
    if (-not $IsWindows) {
        $runnerSource = Join-Path $PSScriptRoot "../integrations/github-app/runner/uci-runner.ps1"
        $runnerRoot = Join-Path $tempRoot "runner-test"
        $runnerBin = Join-Path $runnerRoot "bin"
        $runnerEngine = Join-Path $runnerRoot "engine"
        $runnerWorkspace = Join-Path $runnerRoot "workspace"
        New-Item -ItemType Directory -Path $runnerBin, $runnerEngine, $runnerWorkspace -Force | Out-Null
        $runnerPath = Join-Path $runnerBin "uci-runner.ps1"
        Copy-Item -LiteralPath $runnerSource -Destination $runnerPath -Force
        $fakeEngine = @'
param(
    [Parameter(Position = 0)][string]$Command,
    [string]$Capability,
    [string]$ProjectPath,
    [switch]$Approve,
    [int]$TimeoutSeconds
)
[pscustomobject]@{
    command = $Command
    capability = $Capability
    projectPath = $ProjectPath
    approved = $Approve.IsPresent
    timeoutSeconds = $TimeoutSeconds
    hasGithubToken = -not [string]::IsNullOrWhiteSpace($env:GITHUB_TOKEN)
} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $ProjectPath ".runner-invocation.json")
if (Test-Path -LiteralPath (Join-Path $ProjectPath ".runner-sleep")) {
    Start-Sleep -Seconds 5
}
exit 0
'@
        Set-Content -LiteralPath (Join-Path $runnerEngine "cicd.ps1") -Value $fakeEngine -Encoding utf8
        $previousGithubToken = $env:GITHUB_TOKEN
        try {
            $env:GITHUB_TOKEN = "must-not-reach-runner-child"
            $runnerOutput = & pwsh -NoProfile -File $runnerPath execute -Capability lint -Workspace $runnerWorkspace -TimeoutMs 1500 2>&1 | Out-String
            Assert-True ($LASTEXITCODE -eq 0) "trusted runner entrypoint must invoke the engine; output: $runnerOutput"
            $runnerInvocation = Get-Content -LiteralPath (Join-Path $runnerWorkspace ".runner-invocation.json") -Raw | ConvertFrom-Json
            Assert-True ($runnerInvocation.command -eq "execute-capability") "runner must invoke only the capability-scoped engine command"
            Assert-True ($runnerInvocation.capability -eq "lint") "runner must forward only the selected allowlisted capability"
            Assert-True ($runnerInvocation.approved -eq $true) "runner must require explicit approval from the signed worker grant"
            Assert-True ($runnerInvocation.timeoutSeconds -eq 2) "runner must round the remaining millisecond budget up to seconds"
            Assert-True ($runnerInvocation.hasGithubToken -eq $false) "runner must not forward GitHub credentials into the engine child"
            $invalidRunnerCapability = & pwsh -NoProfile -File $runnerPath execute -Capability delivery -Workspace $runnerWorkspace -TimeoutMs 1000 2>&1 | Out-String
            Assert-True ($LASTEXITCODE -ne 0) "trusted runner must reject delivery capability"
            $unsafeRunnerWorkspace = $runnerWorkspace + "/../workspace"
            $unsafeRunnerOutput = & pwsh -NoProfile -File $runnerPath execute -Capability lint -Workspace $unsafeRunnerWorkspace -TimeoutMs 1000 2>&1 | Out-String
            Assert-True ($LASTEXITCODE -ne 0) "trusted runner must reject workspace traversal"
            New-Item -ItemType File -Path (Join-Path $runnerWorkspace ".runner-sleep") -Force | Out-Null
            $timeoutRunnerOutput = & pwsh -NoProfile -File $runnerPath execute -Capability lint -Workspace $runnerWorkspace -TimeoutMs 1000 2>&1 | Out-String
            Assert-True ($LASTEXITCODE -eq 124) "trusted runner must terminate the engine when its wall-clock budget expires"
        } finally {
            if ($null -eq $previousGithubToken) {
                Remove-Item Env:GITHUB_TOKEN -ErrorAction SilentlyContinue
            } else {
                $env:GITHUB_TOKEN = $previousGithubToken
            }
        }
    }
    $structureRulesPath = Join-Path $tempRoot ".cicd/structure.rules.json"
    $priorRunDiagnosticsPath = Join-Path $tempRoot ".cicd/runs/previous/quality/diagnostics.json"
    New-Item -ItemType Directory -Path (Split-Path -Parent $priorRunDiagnosticsPath) -Force | Out-Null
    Set-Content -LiteralPath $priorRunDiagnosticsPath -Value "[]" -Encoding utf8
    $structureRules = @{
        schemaVersion = "1.0"
        requiredFiles = @("sample.py", "README.md")
        requiredDirectories = @("src", "docs")
        forbiddenPaths = @("Cargo.toml", ".cicd/runs/previous/quality/diagnostics.json")
        forbiddenPathPrefixes = @("src/internal")
    }
    $structureRules | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $structureRulesPath -Encoding utf8
    $internalDirectory = Join-Path $tempRoot "src/internal"
    New-Item -ItemType Directory -Path $internalDirectory -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $internalDirectory "secret-layer.py") -Value "print('forbidden layer')" -Encoding utf8
    New-Item -ItemType File -Path (Join-Path $tempRoot "src/internal-other.py") -Force | Out-Null
    $structureOutput = & pwsh -NoProfile -File $scriptPath inspect-structure -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 1) "structure audit must fail when required and forbidden paths violate rules; output: $structureOutput"
    Assert-True ($structureOutput -match "STRUCTURE_REQUIRED_FILE") "structure audit must report missing required files"
    Assert-True ($structureOutput -match "STRUCTURE_REQUIRED_DIRECTORY") "structure audit must report missing required directories"
    Assert-True ($structureOutput -match "STRUCTURE_FORBIDDEN_PATH") "structure audit must report forbidden paths"
    Assert-True ($structureOutput -match "STRUCTURE_FORBIDDEN_PATH_PREFIX") "structure audit must report forbidden architecture path prefixes"
    Assert-True ($structureOutput -match "somente leitura") "structure audit must declare read-only behavior"
    $generatedDiagnosticsPath = Join-Path $tempRoot ".cicd/quality/diagnostics.json"
    Assert-True (Test-Path -LiteralPath $generatedDiagnosticsPath) "structure audit must persist normalized diagnostics for the quality gate"
    $generatedPolicyPath = Join-Path $tempRoot ".cicd/quality-gate-policy.json"
    Assert-True (Test-Path -LiteralPath $generatedPolicyPath) "init must create a safe default quality gate policy"
    $generatedGateOutput = & pwsh -NoProfile -File $scriptPath quality-gate -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 1) "quality gate must consume structure audit diagnostics and block structural errors; output: $generatedGateOutput"

    . (Join-Path $tempRoot "Modules/Engine/StructureAudit.ps1")
    $structureAudit = Get-CicdStructureAudit -ProjectRoot $tempRoot -RulesPath ".cicd/structure.rules.json"
    Assert-True (@($structureAudit.findings | Where-Object { $_.path -eq ".cicd/runs/previous/quality/diagnostics.json" }).Count -eq 0) "prior run state must be excluded from structure policy findings"
    if (-not $IsWindows) {
        $linkedStateTarget = Join-Path $tempRoot "linked-state-target"
        $safeLinkTarget = Join-Path $tempRoot "src/safe-target.py"
        Set-Content -LiteralPath $safeLinkTarget -Value "print('safe target')" -Encoding utf8
        $forbiddenLinkPath = Join-Path $tempRoot "src/internal/linked.py"
        New-Item -ItemType SymbolicLink -Path $forbiddenLinkPath -Target $safeLinkTarget | Out-Null
        $linkAudit = Get-CicdStructureAudit -ProjectRoot $tempRoot -RulesPath ".cicd/structure.rules.json"
        Assert-True (@($linkAudit.findings | Where-Object { $_.ruleId -eq "STRUCTURE_SYMLINK_SKIPPED" -and $_.path -eq "src/internal/linked.py" }).Count -eq 1) "structure audit must report a symlink without following its target"
        Assert-True (@($linkAudit.findings | Where-Object { $_.ruleId -eq "STRUCTURE_FORBIDDEN_PATH_PREFIX" -and $_.path -eq "src/internal/linked.py" }).Count -eq 1) "forbidden prefixes must still match the symlink entry itself"
        Remove-Item -LiteralPath $forbiddenLinkPath -Force
        $managedRunsPath = Join-Path $tempRoot ".cicd/runs"
        Remove-Item -LiteralPath $managedRunsPath -Recurse -Force
        New-Item -ItemType Directory -Path $linkedStateTarget | Out-Null
        New-Item -ItemType SymbolicLink -Path $managedRunsPath -Target $linkedStateTarget | Out-Null
        $linkedStateAudit = Get-CicdStructureAudit -ProjectRoot $tempRoot -RulesPath ".cicd/structure.rules.json"
        Assert-True (@($linkedStateAudit.findings | Where-Object { $_.ruleId -eq "STRUCTURE_SYMLINK_SKIPPED" -and $_.path -eq ".cicd/runs" }).Count -eq 1) "a linked managed state root must still be reported and skipped"
        Remove-Item -LiteralPath $managedRunsPath -Force
        New-Item -ItemType Directory -Path $managedRunsPath | Out-Null
    }
    $prefixAudit = Get-CicdStructureAudit -ProjectRoot $tempRoot -RulesPath ".cicd/structure.rules.json"
    Assert-True (@($prefixAudit.findings | Where-Object { $_.ruleId -eq "STRUCTURE_FORBIDDEN_PATH_PREFIX" -and $_.path -eq "src/internal/secret-layer.py" }).Count -eq 1) "forbidden path prefixes must match descendants, not only exact directory names"
    Assert-True (@($prefixAudit.findings | Where-Object { $_.ruleId -eq "STRUCTURE_FORBIDDEN_PATH_PREFIX" -and $_.path -eq "src/internal-other.py" }).Count -eq 0) "forbidden path prefixes must respect path segment boundaries"
    $structureRules.forbiddenPathPrefixes = @("../outside")
    $structureRules | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $structureRulesPath -Encoding utf8
    $prefixTraversalOutput = & pwsh -NoProfile -File $scriptPath inspect-structure -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -ne 0) "structure audit must reject traversal in architecture path prefixes"
    $legacyStructureRules = @{
        schemaVersion = "1.0"
        requiredFiles = @()
        requiredDirectories = @()
        forbiddenPaths = @()
    }
    $legacyStructureRules | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $structureRulesPath -Encoding utf8
    $legacyStructureAudit = Get-CicdStructureAudit -ProjectRoot $tempRoot -RulesPath ".cicd/structure.rules.json"
    Assert-True ($legacyStructureAudit.readOnly) "structure rules without forbiddenPathPrefixes must remain backward compatible"
    Assert-True ($structureAudit.diagnostics.Count -ge 3) "structure audit must expose normalized diagnostic findings"
    foreach ($diagnostic in $structureAudit.diagnostics) {
        Assert-True ($diagnostic.schemaVersion -eq "1.0") "structure diagnostic must use the shared schema version"
        Assert-True ($diagnostic.capability -eq "structure") "structure diagnostic must identify its capability"
        Assert-True (-not [string]::IsNullOrWhiteSpace($diagnostic.ruleId)) "structure diagnostic must include a stable rule ID"
        Assert-True (-not [string]::IsNullOrWhiteSpace($diagnostic.file)) "structure diagnostic must include a project-relative file path"
    }
    $structureRules.requiredFiles = @("../outside.txt")
    $structureRules.requiredDirectories = @()
    $structureRules.forbiddenPaths = @()
    $structureRules | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $structureRulesPath -Encoding utf8
    $null = & pwsh -NoProfile -File $scriptPath inspect-structure -ProjectPath $tempRoot 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 1) "structure audit must reject rule paths that traverse outside the project root"
    $planPath = Join-Path $tempRoot ".cicd/plans/latest-plan.json"
    Assert-True (Test-Path -LiteralPath $planPath) "plan must persist JSON"
    $plan = Get-Content -LiteralPath $planPath -Raw | ConvertFrom-Json
    Assert-True (-not $plan.execution.performed) "plan execution flag must remain false"
    Assert-True ($plan.steps.Count -ge 15) "plan must include language-specific check/test/build stages"
    $pythonLintPlanStep = $plan.steps | Where-Object { $_.id -eq "python-lint" } | Select-Object -First 1
    $goVetPlanStep = $plan.steps | Where-Object { $_.id -eq "go-vet" } | Select-Object -First 1
    $pythonBuildPlanStep = $plan.steps | Where-Object { $_.id -eq "python-build" } | Select-Object -First 1
    Assert-True ($pythonLintPlanStep.capability -eq "lint") "Ruff must be classified as lint"
    Assert-True ($goVetPlanStep.capability -eq "code-analysis") "Go vet must be classified as code analysis"
    Assert-True ($pythonBuildPlanStep.capability -eq "build") "package build must have its own capability"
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
    . (Join-Path $tempRoot "Core/Logger.ps1")
    $result = New-CicdResult -Id "unit" -Name "Unit result" -Status "FAILED" -Summary "expected failure"
    Assert-True ($result.status -eq "FAILED") "result contract must preserve status"
    Assert-True ((Get-CicdExitCode -Results @($result)) -eq 1) "failed result maps to exit code 1"
    $blockedResult = New-CicdResult -Id "blocked" -Name "Missing tool" -Status "BLOCKED"
    Assert-True ((Get-CicdExitCode -Results @($blockedResult)) -eq 3) "blocked result must not look successful"

    . (Join-Path $tempRoot "Core/Process.ps1")
    . (Join-Path $tempRoot "Modules/Adapters/Registry.ps1")
    $lintAdapterDefinition = Get-CicdAdapterDefinition -StepId "python-lint" -ProjectRoot $tempRoot
    $stylelintAdapterDefinition = Get-CicdAdapterDefinition -StepId "css-lint" -ProjectRoot $tempRoot
    Assert-True ($stylelintAdapterDefinition.diagnosticsFormat -eq "stylelint-json" -and ($stylelintAdapterDefinition.arguments -join " ") -eq "**/*.{css,scss,sass}") "Stylelint adapter must declare structured JSON output without changing its canonical command"
    $analysisAdapterDefinition = Get-CicdAdapterDefinition -StepId "go-vet" -ProjectRoot $tempRoot
    Assert-True ($lintAdapterDefinition.capability -eq "lint") "adapter registry must expose lint capability"
    Assert-True ($analysisAdapterDefinition.capability -eq "code-analysis") "adapter registry must expose code-analysis capability"
    Assert-True ($lintAdapterDefinition.diagnosticsFormat -eq "ruff-json" -and ($lintAdapterDefinition.arguments -join " ") -eq "check .") "Ruff adapter must declare structured JSON output without changing its canonical command"
    . (Join-Path $tempRoot "Modules/Engine/Ups.ps1")
    . (Join-Path $tempRoot "Modules/Engine/Plan.ps1")
    . (Join-Path $tempRoot "Modules/Engine/Executor.ps1")
    $ruffFixtureJson = ConvertTo-Json -InputObject @(
        @{ code="F401"; message="Imported but unused"; filename="src/sample.py"; location=@{ row=2; column=8 } }
    ) -Depth 8
    $ruffFixture = ConvertFrom-CicdRuffDiagnostics -Json $ruffFixtureJson -ProjectRoot $tempRoot
    $ruffFixtureDiagnostics = @($ruffFixture.diagnostics)
    Assert-True $ruffFixture.valid "valid Ruff JSON must parse"
    Assert-True ($ruffFixtureDiagnostics.Count -eq 1) "Ruff parser must return one normalized diagnostic"
    Assert-True ($ruffFixtureDiagnostics[0].capability -eq "lint" -and $ruffFixtureDiagnostics[0].ruleId -eq "RUFF_F401") "Ruff diagnostic must preserve lint capability and rule identity"
    Assert-True ($ruffFixtureDiagnostics[0].file -eq "src/sample.py" -and $ruffFixtureDiagnostics[0].line -eq 2 -and $ruffFixtureDiagnostics[0].column -eq 8) "Ruff diagnostic must preserve safe source location"
    $rubocopFixtureJson = ConvertTo-Json -Depth 8 -InputObject @{
        metadata = @{ rubocop_version = "1.70.0" }
        files = @(@{
            path = "lib/sample.rb"
            offenses = @(@{
                severity = "convention"
                message = "Prefer single-quoted strings."
                cop_name = "Style/StringLiterals"
                location = @{ start_line = 4; start_column = 9 }
            },@{
                severity = "error"
                message = "Unexpected token."
                cop_name = "Lint/Syntax"
                location = @{ start_line = 8; start_column = 2 }
            },@{
                severity = "info"
                message = "Informational offense."
                cop_name = "Style/Documentation"
            })
        })
        summary = @{ offense_count = 2 }
    }
    $rubocopFixture = ConvertFrom-CicdRubocopDiagnostics -Json $rubocopFixtureJson -ProjectRoot $tempRoot
    $rubocopFindings = @($rubocopFixture.diagnostics)
    Assert-True $rubocopFixture.valid "valid RuboCop JSON must parse"
    Assert-True ($rubocopFindings.Count -eq 3) "RuboCop parser must return every offense"
    Assert-True ($rubocopFindings[0].ruleId -eq "RUBOCOP_STYLE_STRINGLITERALS" -and $rubocopFindings[0].severity -eq "warning") "RuboCop convention offense must map to a contract-compliant uppercase rule ID and warning"
    Assert-True ($rubocopFindings[1].severity -eq "error" -and $rubocopFindings[1].line -eq 8 -and $rubocopFindings[1].column -eq 2) "RuboCop errors and source positions must be preserved"
    Assert-True ($rubocopFindings[1].ruleId -eq "RUBOCOP_LINT_SYNTAX" -and $rubocopFindings[1].ruleId -cmatch '^[A-Z][A-Z0-9_]*$') "RuboCop rule IDs must satisfy the normalized contract"
    $rubocopEmptyFiles = ConvertFrom-CicdRubocopDiagnostics -Json '{"files":[]}' -ProjectRoot $tempRoot
    Assert-True ($rubocopEmptyFiles.valid -and @($rubocopEmptyFiles.diagnostics).Count -eq 0) "empty RuboCop files collection must remain valid"
    foreach ($malformedRubocopJson in @('{"files":[{"path":"lib/sample.rb"}]}', '{"files":[{"path":"lib/sample.rb","offenses":null}]}', '{"files":[{"path":"lib/sample.rb","offenses":"invalid"}]}', '{"files":[{"path":"lib/sample.rb","offenses":[null]}]}')) {
        $malformedRubocop = ConvertFrom-CicdRubocopDiagnostics -Json $malformedRubocopJson -ProjectRoot $tempRoot
        Assert-True (-not $malformedRubocop.valid -and @($malformedRubocop.diagnostics | Where-Object { $_.ruleId -eq "LINT_OUTPUT_INVALID" }).Count -ge 1) "malformed RuboCop file/offense structures must fail closed"
    }
    $rubocopUnknownSeverityJson = ConvertTo-Json -Depth 6 -InputObject @{ files = @(@{ path = "lib/sample.rb"; offenses = @(@{ severity="notice"; message="unknown severity"; cop_name="Lint/Syntax" }) }) }
    $rubocopUnknownSeverity = ConvertFrom-CicdRubocopDiagnostics -Json $rubocopUnknownSeverityJson -ProjectRoot $tempRoot
    Assert-True (-not $rubocopUnknownSeverity.valid -and @($rubocopUnknownSeverity.diagnostics | Where-Object { $_.ruleId -eq "LINT_OUTPUT_INVALID" }).Count -eq 1) "unknown RuboCop severities must invalidate structured output"
    $rubocopInvalid = ConvertFrom-CicdRubocopDiagnostics -Json "{invalid-json" -ProjectRoot $tempRoot
    Assert-True (-not $rubocopInvalid.valid) "malformed RuboCop output must fail closed"
    $rubocopUnsafeJson = ConvertTo-Json -Depth 6 -InputObject @{ files = @(@{ path = "../outside.rb"; offenses = @(@{ severity="error"; message="unsafe"; cop_name="Lint/Syntax" }) }) }
    $rubocopUnsafe = ConvertFrom-CicdRubocopDiagnostics -Json $rubocopUnsafeJson -ProjectRoot $tempRoot
    Assert-True (-not $rubocopUnsafe.valid -and $rubocopUnsafe.diagnostics[0].ruleId -eq "LINT_DIAGNOSTIC_PATH_INVALID") "RuboCop paths outside the project must be rejected"


    $stylelintFixtureJson = ConvertTo-Json -Depth 8 -InputObject @(
        @{ source="styles/main.css"; warnings=@(
            @{ line=4; column=3; rule="color-no-invalid-hex"; severity="error"; text="Unexpected invalid hex color" },
            @{ line=7; column=1; rule="declaration-no-important"; severity="warning"; text="Unexpected !important" }
        ); deprecations=@(); invalidOptionWarnings=@() }
    )
    $stylelintFixture = ConvertFrom-CicdStylelintDiagnostics -Json $stylelintFixtureJson -ProjectRoot $tempRoot
    $stylelintFindings = @($stylelintFixture.diagnostics)
    Assert-True $stylelintFixture.valid "valid Stylelint JSON must parse"
    Assert-True ($stylelintFindings.Count -eq 2) "Stylelint parser must return every warning"
    Assert-True ($stylelintFindings[0].ruleId -eq "STYLELINT_COLOR_NO_INVALID_HEX" -and $stylelintFindings[0].severity -eq "error") "Stylelint must preserve rule identity and error severity"
    Assert-True ($stylelintFindings[0].file -eq "styles/main.css" -and $stylelintFindings[0].line -eq 4 -and $stylelintFindings[0].column -eq 3) "Stylelint must preserve safe source location"
    $stylelintUnknownSeverityJson = ConvertTo-Json -Depth 6 -InputObject @(@{ source="styles/main.css"; warnings=@(@{rule="color-no-invalid-hex";severity="critical";text="unknown severity"}) })
    $stylelintUnknownSeverity = ConvertFrom-CicdStylelintDiagnostics -Json $stylelintUnknownSeverityJson -ProjectRoot $tempRoot
    Assert-True (-not $stylelintUnknownSeverity.valid -and @($stylelintUnknownSeverity.diagnostics | Where-Object { $_.ruleId -eq "LINT_OUTPUT_INVALID" }).Count -eq 1) "unknown Stylelint severities must invalidate structured output"
    $stylelintInvalid = ConvertFrom-CicdStylelintDiagnostics -Json "{invalid-json" -ProjectRoot $tempRoot
    Assert-True (-not $stylelintInvalid.valid) "malformed Stylelint output must fail closed"
    $stylelintUnsafeJson = ConvertTo-Json -Depth 6 -InputObject @(@{ source="../outside.css"; warnings=@(@{rule="color-no-invalid-hex";severity="error";text="unsafe"}) })
    $stylelintUnsafe = ConvertFrom-CicdStylelintDiagnostics -Json $stylelintUnsafeJson -ProjectRoot $tempRoot
    Assert-True (-not $stylelintUnsafe.valid -and $stylelintUnsafe.diagnostics[0].ruleId -eq "LINT_DIAGNOSTIC_PATH_INVALID") "Stylelint paths outside the project must be rejected"

    $ruffEmpty = ConvertFrom-CicdRuffDiagnostics -Json "[]" -ProjectRoot $tempRoot
    Assert-True ($ruffEmpty.valid -and @($ruffEmpty.diagnostics).Count -eq 0) "empty Ruff output must be a valid clean result"
    $ruffInvalid = ConvertFrom-CicdRuffDiagnostics -Json "{invalid-json" -ProjectRoot $tempRoot
    Assert-True (-not $ruffInvalid.valid -and $ruffInvalid.diagnostics[0].ruleId -eq "LINT_OUTPUT_INVALID") "malformed Ruff output must fail closed"
    $ruffUnsafePathJson = ConvertTo-Json -InputObject @(
        @{ code="F401"; message="Unsafe path"; filename="../outside.py"; location=@{ row=1; column=1 } }
    ) -Depth 8
    $ruffUnsafePath = ConvertFrom-CicdRuffDiagnostics -Json $ruffUnsafePathJson -ProjectRoot $tempRoot
    Assert-True ($ruffUnsafePath.diagnostics[0].ruleId -eq "LINT_DIAGNOSTIC_PATH_INVALID") "Ruff paths outside the project must be rejected"
    $capabilityConfig = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
    $capabilityConfig.pipeline.check = $true
    $capabilityConfig.pipeline.test = $false
    $capabilityConfig.pipeline.build = $false
    $capabilityConfig.pipeline.security = $false
    $capabilityConfig.pipeline.delivery = $false
    $capabilityScopedPlan = Invoke-CicdPipeline -ProjectRoot $tempRoot -Config $capabilityConfig -CapabilityFilter @("lint") -EnableQualityGate:$false
    $scopedGoVet = $capabilityScopedPlan.plan.steps | Where-Object { $_.id -eq "go-vet" } | Select-Object -First 1
    $scopedPythonLint = $capabilityScopedPlan.plan.steps | Where-Object { $_.id -eq "python-lint" } | Select-Object -First 1
    $nonLintCheckSteps = @($capabilityScopedPlan.plan.steps | Where-Object { $_.category -eq "check" -and $_.capability -ne "lint" })
    Assert-True ($scopedPythonLint.status -in @("PLANNED", "BLOCKED")) "lint capability must remain selectable"
    Assert-True ($scopedGoVet.status -eq "SKIPPED") "lint-only flow must skip Go vet code analysis"
    Assert-True ($nonLintCheckSteps.Count -gt 0 -and @($nonLintCheckSteps | Where-Object { $_.status -in @("PLANNED", "BLOCKED", "NOT_IMPLEMENTED") }).Count -eq 0) "lint-only flow must exclude all non-lint check capabilities"
    if (-not $IsWindows) {
        $linkedArtifactProject = Join-Path $tempRoot "linked-artifact-project"
        $linkedArtifactOutside = Join-Path $tempRoot "linked-artifact-outside"
        New-Item -ItemType Directory -Path (Join-Path $linkedArtifactProject ".cicd") -Force | Out-Null
        New-Item -ItemType Directory -Path $linkedArtifactOutside | Out-Null
        New-Item -ItemType SymbolicLink -Path (Join-Path $linkedArtifactProject ".cicd/artifacts") -Target $linkedArtifactOutside | Out-Null
        $linkRejected = $false
        try { New-CicdSourceArtifact -ProjectRoot $linkedArtifactProject | Out-Null } catch {
            $linkRejected = $_.Exception.Message -match "symlink/junction"
        }
        Assert-True $linkRejected "source artifact creation must reject a linked artifacts directory"
        Assert-True (@(Get-ChildItem -LiteralPath $linkedArtifactOutside -Force).Count -eq 0) "artifact creation must not write through an artifacts symlink"
    }

    $syntheticPlanSteps = @(
        @{ id="quality-check"; category="check" },
        @{ id="quality-tests"; category="test" },
        @{ id="quality-security"; category="security" },
        @{ id="quality-build"; category="build" }
    )
    $syntheticPipelineResults = @(
        @{ id="quality-check"; status="FAILED"; summary="Lint command failed"; tool="ruff"; diagnostics=@($ruffFixtureDiagnostics[0]) },
        @{ id="quality-tests"; status="BLOCKED"; summary="Test runner missing"; tool="pytest" },
        @{ id="quality-security"; status="NOT_IMPLEMENTED"; summary="Security adapter unavailable"; tool="semgrep" },
        @{ id="quality-build"; status="FAILED"; summary="Build command failed"; tool="npm" }
    )
    $pipelineDiagnostics = @(Get-CicdPipelineQualityDiagnostics -Results $syntheticPipelineResults -PlanSteps $syntheticPlanSteps)
    Assert-True ($pipelineDiagnostics.Count -eq 5) "native findings and failed, blocked and unimplemented pipeline stages must become quality diagnostics"
    Assert-True (@($pipelineDiagnostics | Where-Object { $_.capability -eq "code-analysis" -and $_.severity -eq "error" }).Count -eq 1) "check failures must map to blocking code-analysis diagnostics"
    Assert-True (@($pipelineDiagnostics | Where-Object { $_.capability -eq "test" -and $_.severity -eq "error" }).Count -eq 1) "test failures must map to blocking test diagnostics"
    Assert-True (@($pipelineDiagnostics | Where-Object { $_.capability -eq "security" -and $_.severity -eq "error" }).Count -eq 1) "security failures must map to blocking security diagnostics"
    Assert-True (@($pipelineDiagnostics | Where-Object { $_.capability -eq "build" -and $_.severity -eq "error" }).Count -eq 1) "build failures must map to blocking build diagnostics"
    Assert-True (@($pipelineDiagnostics | Where-Object { $_.capability -eq "lint" -and $_.ruleId -eq "RUFF_F401" }).Count -eq 1) "native Ruff diagnostics must be included in the combined pipeline gate input"
    $pwshName = "pwsh"
    if ($IsWindows) { $pwshName = "pwsh.exe" }
    $pwsh = Join-Path $PSHOME $pwshName
    $successScript = Join-Path $tempRoot "process-success.ps1"
    $successScriptContent = @('Write-Output "runner-ok"', 'exit 0') -join [Environment]::NewLine
    Set-Content -LiteralPath $successScript -Value $successScriptContent -Encoding utf8
    $processOk = Invoke-CicdProcess -Executable $pwsh -Arguments @("-NoProfile", "-File", $successScript) -WorkingDirectory $tempRoot -TimeoutSeconds 15
    Assert-True (-not $processOk.timedOut) "process runner must not time out a short process"
    Assert-True ($processOk.exitCode -eq 0) "process runner must capture exit code 0"
    Assert-True ($processOk.stdout -match "runner-ok") "process runner must capture stdout"
    Assert-True ($processOk.durationMs -ge 0) "process runner must record duration"

    $failureScript = Join-Path $tempRoot "process-failure.ps1"
    $failureScriptContent = @('Write-Error "expected-error"', 'exit 7') -join [Environment]::NewLine
    Set-Content -LiteralPath $failureScript -Value $failureScriptContent -Encoding utf8
    $processFail = Invoke-CicdProcess -Executable $pwsh -Arguments @("-NoProfile", "-File", $failureScript) -WorkingDirectory $tempRoot -TimeoutSeconds 15
    Assert-True ($processFail.exitCode -ne 0) "process runner must preserve non-zero exit codes"
    Assert-True (-not [string]::IsNullOrEmpty($processFail.stderr)) "process runner must capture stderr"

    $timeoutScript = Join-Path $tempRoot "process-timeout.ps1"
    Set-Content -LiteralPath $timeoutScript -Value 'Start-Sleep -Seconds 5' -Encoding utf8
    $processTimeout = Invoke-CicdProcess -Executable $pwsh -Arguments @("-NoProfile", "-File", $timeoutScript) -WorkingDirectory $tempRoot -TimeoutSeconds 1
    Assert-True ($processTimeout.timedOut) "process runner must enforce timeout"

    $redacted = Protect-CicdOutput -Text "token=supersecret authorization: Bearer abcdefghijklmnop"
    Assert-True ($redacted -notmatch "supersecret|abcdefghijklmnop") "report output must redact common secrets"
    Assert-True (@(Get-CicdUpsAllowedAdapters).Count -eq 45) "UPS allowlist must load all canonical catalog adapters"
    Assert-True ((Get-CicdAdapter -StepId "python-tests" -ProjectRoot $tempRoot).tool -eq "pytest") "known adapter must resolve from canonical catalog"
    $javascriptAdapter = Get-CicdAdapter -StepId "js-tests" -ProjectRoot $tempRoot
    Assert-True ($javascriptAdapter.ecosystem -eq "javascript") "adapter must expose its declared ecosystem for dependency preflight"

    $stepScopedProject = Join-Path $tempRoot "step-scoped-dependency-preflight"
    New-Item -ItemType Directory -Path $stepScopedProject | Out-Null
    Set-Content -LiteralPath (Join-Path $stepScopedProject "package.json") -Value "{ invalid json" -Encoding utf8
    $pythonLintPreflight = Test-CicdAdapterDependencies -ProjectRoot $stepScopedProject -Ecosystem "python" -StepId "python-lint"
    Assert-True ($pythonLintPreflight.available) "Python Ruff lint must not be blocked by an unrelated malformed JavaScript manifest"
    $phpValidatePreflight = Test-CicdAdapterDependencies -ProjectRoot $stepScopedProject -Ecosystem "php" -StepId "php-build"
    Assert-True ($phpValidatePreflight.available) "Composer validate must not require vendor dependencies or parse unrelated manifests"
    foreach ($blockedStep in @(
        @{ ecosystem="python"; id="python-tests" },
        @{ ecosystem="python"; id="python-build" },
        @{ ecosystem="php"; id="php-lint" },
        @{ ecosystem="php"; id="php-tests" }
    )) {
        $unverifiedPreflight = Test-CicdAdapterDependencies -ProjectRoot $stepScopedProject -Ecosystem $blockedStep.ecosystem -StepId $blockedStep.id
        Assert-True (-not $unverifiedPreflight.available -and $unverifiedPreflight.reason -match "não são verificadas|não é verificada") "$($blockedStep.id) must be blocked until its ecosystem dependencies can be verified safely"
    }
    $unknownPythonStep = Test-CicdAdapterDependencies -ProjectRoot $stepScopedProject -Ecosystem "python" -StepId "python-custom"
    Assert-True (-not $unknownPythonStep.available -and $unknownPythonStep.reason -match "sem política") "unknown Python steps must fail closed"
    $unknownPhpStep = Test-CicdAdapterDependencies -ProjectRoot $stepScopedProject -Ecosystem "php" -StepId "php-custom"
    Assert-True (-not $unknownPhpStep.available -and $unknownPhpStep.reason -match "sem política") "unknown PHP steps must fail closed"
    $unknownJavaScriptStep = Test-CicdAdapterDependencies -ProjectRoot $stepScopedProject -Ecosystem "javascript" -StepId "js-custom"
    Assert-True (-not $unknownJavaScriptStep.available -and $unknownJavaScriptStep.reason -match "sem política") "unknown JavaScript steps must fail closed instead of inheriting a generic dependency policy"

    $dependencyProject = Join-Path $tempRoot "dependency-preflight"
    New-Item -ItemType Directory -Path $dependencyProject | Out-Null
    @{ name="no-dependencies"; scripts=@{ test="node test.js" } } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $dependencyProject "package.json") -Encoding utf8
    $noDependencyCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True ($noDependencyCheck.available) "JavaScript project without declared packages must not require node_modules"

    @{ name="optional-only"; optionalDependencies=@{ "optional-package"="^1.0.0" } } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $dependencyProject "package.json") -Encoding utf8
    $optionalOnlyCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True ($optionalOnlyCheck.available) "optionalDependencies must be shape-validated but must not block when absent from node_modules"

    @{ name="no-dependencies"; scripts=@{ test="node test.js" } } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $dependencyProject "package.json") -Encoding utf8

    foreach ($invalidManifest in @(
        @{ name="object-spec"; dependencies=@{ "safe-package"=@{ version="1.0.0" } } },
        @{ name="blank-spec"; devDependencies=@{ "safe-package"=" " } },
        @{ name="numeric-optional-spec"; optionalDependencies=@{ "optional-package"=1 } },
        @{ name="invalid-package-name"; dependencies=@{ "../outside"="1.0.0" } }
    )) {
        $invalidManifest | ConvertTo-Json -Depth 5 |
            Set-Content -LiteralPath (Join-Path $dependencyProject "package.json") -Encoding utf8
        $invalidManifestCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
        Assert-True (-not $invalidManifestCheck.available) "malformed dependency names/specifications must fail preflight closed"
    }

    @{ name="missing-dependencies"; dependencies=@{ "safe-package"="1.0.0"; "@types/node"="22.0.0" }; devDependencies=@{ "test-runner"="2.0.0" } } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $dependencyProject "package.json") -Encoding utf8
    $missingDependencyCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True (-not $missingDependencyCheck.available -and $missingDependencyCheck.reason -match "node_modules") "declared JavaScript dependencies without node_modules must be blocked before execution"

    $modulesFixture = Join-Path $dependencyProject "node_modules"
    New-Item -ItemType Directory -Path $modulesFixture | Out-Null
    $emptyModulesCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True (-not $emptyModulesCheck.available -and $emptyModulesCheck.reason -match "safe-package|test-runner|@types/node") "an empty node_modules directory must not satisfy declared dependencies"

    foreach ($packageName in @("safe-package", "test-runner", "@types/node")) {
        $packageFixture = Join-Path $modulesFixture ($packageName.Replace('/', [System.IO.Path]::DirectorySeparatorChar))
        New-Item -ItemType Directory -Path $packageFixture -Force | Out-Null
        @{ name=$packageName; version="1.0.0" } |
            ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $packageFixture "package.json") -Encoding utf8
    }
    $availableDependencyCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True ($availableDependencyCheck.available) "all direct required packages, including scoped packages, with local manifests must satisfy the presence preflight"

    @{ name="different-package"; version="1.0.0" } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $modulesFixture "safe-package/package.json") -Encoding utf8
    $mismatchedInstalledPackageCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True (-not $mismatchedInstalledPackageCheck.available -and $mismatchedInstalledPackageCheck.reason -match "safe-package") "an installed package manifest must identify the exact declared package name"
    @{ name="safe-package"; version="1.0.0" } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $modulesFixture "safe-package/package.json") -Encoding utf8

    Set-Content -LiteralPath (Join-Path $modulesFixture "safe-package/package.json") -Value "{ invalid json" -Encoding utf8
    $malformedInstalledPackageCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True (-not $malformedInstalledPackageCheck.available -and $malformedInstalledPackageCheck.reason -match "Não foi possível validar") "malformed installed package manifests must fail closed"
    @{ name="safe-package"; version="1.0.0" } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $modulesFixture "safe-package/package.json") -Encoding utf8

    Remove-Item -LiteralPath (Join-Path $modulesFixture "test-runner") -Recurse -Force
    $partialModulesCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True (-not $partialModulesCheck.available -and $partialModulesCheck.reason -match "test-runner") "a partially populated node_modules directory must be blocked"

    $malformedDependencyProject = Join-Path $tempRoot "malformed-dependency-preflight"
    New-Item -ItemType Directory -Path $malformedDependencyProject | Out-Null
    Set-Content -LiteralPath (Join-Path $malformedDependencyProject "package.json") -Value "{ invalid json" -Encoding utf8
    $malformedDependencyCheck = Test-CicdAdapterDependencies -ProjectRoot $malformedDependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True (-not $malformedDependencyCheck.available) "malformed package manifests must fail dependency preflight closed"
    Assert-True ((Get-CicdAdapter -StepId "go-tests" -ProjectRoot $tempRoot).arguments -join " " -eq "test ./...") "Go test adapter must use canonical test command"
    Assert-True ((Get-CicdAdapter -StepId "rust-tests" -ProjectRoot $tempRoot).arguments -join " " -eq "test --workspace") "Rust test adapter must target workspace"
    Assert-True ((Get-CicdAdapter -StepId "dotnet-tests" -ProjectRoot $tempRoot).arguments -join " " -eq "test") ".NET test adapter must use dotnet test"
    Assert-True ((Get-CicdAdapter -StepId "java-tests" -ProjectRoot $tempRoot).tool -eq "mvn") "Java adapter must select Maven from pom.xml"
    $gradleProject = Join-Path $tempRoot "gradle-project"
    New-Item -ItemType Directory -Path $gradleProject | Out-Null
    Set-Content -LiteralPath (Join-Path $gradleProject "build.gradle.kts") -Value "plugins {}" -Encoding utf8
    Assert-True ((Get-CicdAdapter -StepId "java-tests" -ProjectRoot $gradleProject).tool -eq "gradle") "Java adapter must select Gradle when Maven marker is absent"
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

    # Quality Gate CLI: normalized diagnostics are evaluated fail-closed without running project code.
    $qualityDirectory = Join-Path $tempRoot ".cicd/quality"
    New-Item -ItemType Directory -Path $qualityDirectory -Force | Out-Null
    $qualityDiagnosticsPath = Join-Path $qualityDirectory "diagnostics.json"
    $qualityPolicyPath = Join-Path $tempRoot ".cicd/quality-gate-policy.json"
    $qualityReportPath = Join-Path $qualityDirectory "quality-gate-result.json"
    $qualityPolicy = @{ schemaVersion="1.0"; blockOn=@("error"); failOnInvalidDiagnostics=$true }
    $qualityPolicy | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $qualityPolicyPath -Encoding utf8
    $qualityDiagnostics = @(
        @{ schemaVersion="1.0"; capability="structure"; ruleId="STRUCTURE_REQUIRED_FILE"; severity="warning"; message="README optional"; file="README.md"; tool="smoke" },
        @{ schemaVersion="1.0"; capability="lint"; ruleId="LINT_FIXTURE_ERROR"; severity="error"; message="Fixture error"; file="src/main.ts"; line=3; tool="smoke" }
    )
    $qualityDiagnostics | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $qualityDiagnosticsPath -Encoding utf8
    $qualityOutput = & pwsh -NoProfile -File $scriptPath quality-gate -ProjectPath $tempRoot -QualityDiagnosticsPath $qualityDiagnosticsPath -QualityGatePolicyPath $qualityPolicyPath -QualityGateReportPath $qualityReportPath 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 1) "quality gate must block configured error severity; output: $qualityOutput"
    Assert-True ($qualityOutput -match "BLOCKED") "quality gate must report blocked state; output: $qualityOutput"
    Assert-True (Test-Path -LiteralPath $qualityReportPath) "quality gate must persist an auditable result"
    $qualityResult = Get-Content -LiteralPath $qualityReportPath -Raw | ConvertFrom-Json
    Assert-True (-not $qualityResult.passed) "quality gate result must not pass with blocking errors"
    Assert-True ($qualityResult.counts.error -eq 1 -and $qualityResult.counts.warning -eq 1) "quality gate must count severities"

    $qualityDiagnostics = @(@{ schemaVersion="1.0"; capability="lint"; ruleId="LINT_SUPPRESSED"; severity="error"; message="Temporarily accepted"; file="src/main.ts"; suppression=@{ reason="Tracked remediation"; expiresAt=(Get-Date).ToUniversalTime().AddDays(1).ToString("yyyy-MM-ddTHH:mm:ss.fffZ") } })
    $qualityDiagnostics | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $qualityDiagnosticsPath -Encoding utf8
    $suppressedOutput = & pwsh -NoProfile -File $scriptPath quality-gate -ProjectPath $tempRoot -QualityDiagnosticsPath $qualityDiagnosticsPath -QualityGatePolicyPath $qualityPolicyPath -QualityGateReportPath $qualityReportPath 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "quality gate must honor an explicit unexpired suppression; output: $suppressedOutput"
    $qualityResult = Get-Content -LiteralPath $qualityReportPath -Raw | ConvertFrom-Json
    Assert-True ($qualityResult.passed -and $qualityResult.suppressedCount -eq 1) "unexpired suppression must be visible and non-blocking"

    $qualityDiagnostics = @(@{ schemaVersion="9.9"; capability="lint"; ruleId="bad"; severity="error"; message="Malformed"; file="../outside.ts" })
    $qualityDiagnostics | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $qualityDiagnosticsPath -Encoding utf8
    $invalidOutput = & pwsh -NoProfile -File $scriptPath quality-gate -ProjectPath $tempRoot -QualityDiagnosticsPath $qualityDiagnosticsPath -QualityGatePolicyPath $qualityPolicyPath -QualityGateReportPath $qualityReportPath 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 1) "quality gate must fail closed for malformed diagnostics; output: $invalidOutput"
    $qualityResult = Get-Content -LiteralPath $qualityReportPath -Raw | ConvertFrom-Json
    Assert-True ($qualityResult.invalidDiagnosticIndexes.Count -eq 1) "invalid diagnostic indexes must be reported"

    # PowerShell validation must match the shared contract for optional metadata.
    $qualityDiagnostics = @(
        @{ schemaVersion="1.0"; capability="lint"; ruleId="LINT_BAD_HELP_URI"; severity="warning"; message="Bad URI"; helpUri="http://example.test/help" },
        @{ schemaVersion="1.0"; capability="lint"; ruleId="LINT_EMPTY_TOOL_VERSION"; severity="warning"; message="Empty tool version"; toolVersion="" }
        @{ schemaVersion="1.0"; capability="build"; ruleId="BUILD_INFORMATION"; severity="info"; message="Build metadata is valid." }
    )
    $qualityDiagnostics | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $qualityDiagnosticsPath -Encoding utf8
    $metadataOutput = & pwsh -NoProfile -File $scriptPath quality-gate -ProjectPath $tempRoot -QualityDiagnosticsPath $qualityDiagnosticsPath -QualityGatePolicyPath $qualityPolicyPath -QualityGateReportPath $qualityReportPath 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 1) "quality gate must reject invalid optional metadata; output: $metadataOutput"
    $qualityResult = Get-Content -LiteralPath $qualityReportPath -Raw | ConvertFrom-Json
    Assert-True ($qualityResult.invalidDiagnosticIndexes.Count -eq 2) "invalid optional metadata must be reported for each diagnostic"

    # Pipeline integration: run-scoped diagnostics must gate delivery and ignore stale shared files.
    $qualityRunProject = Join-Path $tempRoot "quality-run-project"
    New-Item -ItemType Directory -Path $qualityRunProject | Out-Null
    & pwsh -NoProfile -File $scriptPath init -ProjectPath $qualityRunProject
    $qualityRunConfigPath = Join-Path $qualityRunProject ".cicd/config.json"
    $qualityRunConfig = Get-Content -LiteralPath $qualityRunConfigPath -Raw | ConvertFrom-Json
    $qualityRunConfig.pipeline.delivery = $true
    $qualityRunConfig | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $qualityRunConfigPath -Encoding utf8
    Set-Content -LiteralPath (Join-Path $qualityRunProject "app.txt") -Value "pipeline fixture" -Encoding utf8
    $qualityRunRulesPath = Join-Path $qualityRunProject ".cicd/structure.rules.json"
    @{ schemaVersion="1.0"; requiredFiles=@("README.md"); requiredDirectories=@(); forbiddenPaths=@() } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $qualityRunRulesPath -Encoding utf8

    $blockedRunOutput = & pwsh -NoProfile -File $scriptPath run -Approve -ProjectPath $qualityRunProject 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 3) "pipeline must return blocked when the Quality Gate rejects structure findings; output: $blockedRunOutput"
    $qualityRunReports = @(Get-ChildItem -LiteralPath (Join-Path $qualityRunProject ".cicd/reports") -Filter "*-run.json" -File)
    Assert-True ($qualityRunReports.Count -eq 1) "blocked pipeline must persist a run report"
    $blockedRunReport = Get-Content -LiteralPath $qualityRunReports[0].FullName -Raw | ConvertFrom-Json
    Assert-True ($blockedRunReport.qualityGate.evaluated -and $blockedRunReport.qualityGate.blocked) "run report must record the blocking gate decision"
    Assert-True (@($blockedRunReport.results | Where-Object { $_.id -eq "quality-gate" -and $_.capability -eq "quality-gate" }).Count -eq 1) "run report must classify the Quality Gate result explicitly"
    Assert-True (@($blockedRunReport.results | Where-Object { $_.id -eq "delivery-source-archive" -and $_.capability -eq "delivery" }).Count -eq 1) "run report must preserve delivery capability for its result"
    Assert-True (@($blockedRunReport.results | Where-Object { $_.id -ne "quality-gate" -and [string]::IsNullOrWhiteSpace([string]$_.capability) }).Count -eq 0) "every pipeline result must carry its planned capability"
    Assert-True (@($blockedRunReport.results | Where-Object { $_.id -eq "delivery-source-archive" -and $_.status -eq "BLOCKED" }).Count -eq 1) "Quality Gate must block source archive delivery"
    $firstRunId = [string]$blockedRunReport.runId
    $firstRunDiagnostics = Join-Path $qualityRunProject (".cicd/runs/" + $firstRunId + "/quality/diagnostics.json")
    Assert-True (Test-Path -LiteralPath $firstRunDiagnostics) "pipeline diagnostics must be stored in a run-specific directory"
    Assert-True ($blockedRunReport.qualityGate.diagnosticsPath -eq $firstRunDiagnostics) "run report must link to its own diagnostics file"
    Assert-True (Test-Path -LiteralPath $blockedRunReport.qualityGate.reportPath) "run report must link to the gate result file"
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $qualityRunProject ".cicd/artifacts"))) "blocked gate must prevent artifact directory creation"

    Set-Content -LiteralPath (Join-Path $qualityRunProject "README.md") -Value "valid project" -Encoding utf8
    $legacyQualityDirectory = Join-Path $qualityRunProject ".cicd/quality"
    New-Item -ItemType Directory -Path $legacyQualityDirectory -Force | Out-Null
    @{ schemaVersion="1.0"; capability="lint"; ruleId="STALE_BLOCKING_ERROR"; severity="error"; message="Stale finding"; file="app.txt" } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $legacyQualityDirectory "diagnostics.json") -Encoding utf8

    $passingRunOutput = & pwsh -NoProfile -File $scriptPath run -Approve -ProjectPath $qualityRunProject 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "pipeline must pass using fresh diagnostics and ignore stale shared diagnostics; output: $passingRunOutput"
    $qualityRunReports = @(Get-ChildItem -LiteralPath (Join-Path $qualityRunProject ".cicd/reports") -Filter "*-run.json" -File)
    Assert-True ($qualityRunReports.Count -eq 2) "each pipeline execution must persist its own report"
    $passingRunReport = $null
    foreach ($candidateReportFile in $qualityRunReports) {
        $candidateReport = Get-Content -LiteralPath $candidateReportFile.FullName -Raw | ConvertFrom-Json
        if ($candidateReport.runId -ne $firstRunId) { $passingRunReport = $candidateReport }
    }
    Assert-True ($null -ne $passingRunReport) "second execution report must have a distinct RunId"
    Assert-True ($passingRunReport.qualityGate.evaluated -and -not $passingRunReport.qualityGate.blocked) "valid current-run diagnostics must pass the gate"
    $secondRunDiagnostics = Join-Path $qualityRunProject (".cicd/runs/" + $passingRunReport.runId + "/quality/diagnostics.json")
    $secondDiagnostics = @(Get-Content -LiteralPath $secondRunDiagnostics -Raw | ConvertFrom-Json)
    Assert-True ($secondDiagnostics.Count -eq 0) "fresh diagnostics must not inherit findings from prior or shared files"
    Assert-True (@(Get-ChildItem -LiteralPath (Join-Path $qualityRunProject ".cicd/artifacts") -Filter "*.zip" -File).Count -eq 1) "passing gate must allow source artifact delivery"

    # A failed or unavailable analysis adapter must also block delivery through the same gate, even without structure rules.
    Remove-Item -LiteralPath $qualityRunRulesPath -Force
    $qualityRunConfig.pipeline.check = $true
    $qualityRunConfig | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $qualityRunConfigPath -Encoding utf8
    Set-Content -LiteralPath (Join-Path $qualityRunProject "sample.py") -Value "import os" -Encoding utf8
    $failedStageOutput = & pwsh -NoProfile -File $scriptPath run -Approve -ProjectPath $qualityRunProject 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -in @(1,3)) "failed or unavailable analysis stage must fail the pipeline; output: $failedStageOutput"
    $qualityRunReports = @(Get-ChildItem -LiteralPath (Join-Path $qualityRunProject ".cicd/reports") -Filter "*-run.json" -File)
    Assert-True ($qualityRunReports.Count -eq 3) "pipeline must persist the failed-stage report"
    $failedStageReport = $null
    foreach ($candidateReportFile in $qualityRunReports) {
        $candidateReport = Get-Content -LiteralPath $candidateReportFile.FullName -Raw | ConvertFrom-Json
        if ($candidateReport.runId -ne $firstRunId -and $candidateReport.runId -ne $passingRunReport.runId) { $failedStageReport = $candidateReport }
    }
    Assert-True ($null -ne $failedStageReport -and $failedStageReport.qualityGate.blocked) "failed analysis must be represented as a blocking gate decision"
    $failedStageDiagnostics = @(Get-Content -LiteralPath $failedStageReport.qualityGate.diagnosticsPath -Raw | ConvertFrom-Json)
    Assert-True (@($failedStageDiagnostics | Where-Object { $_.capability -eq "lint" -and $_.severity -eq "error" }).Count -ge 1) "pipeline gate diagnostics must preserve the selected adapter capability"
    Assert-True (@($failedStageReport.results | Where-Object { $_.id -eq "delivery-source-archive" -and $_.status -eq "BLOCKED" }).Count -eq 1) "failed analysis must block source archive delivery"
    Assert-True (@(Get-ChildItem -LiteralPath (Join-Path $qualityRunProject ".cicd/artifacts") -Filter "*.zip" -File).Count -eq 1) "blocked analysis must not create another source artifact"

    # A JavaScript pipeline with declared dependencies and no installed packages must block before npm starts.
    $dependencyBlockedProject = Join-Path $tempRoot "dependency-blocked-project"
    New-Item -ItemType Directory -Path $dependencyBlockedProject | Out-Null
    & pwsh -NoProfile -File $scriptPath init -ProjectPath $dependencyBlockedProject
    $dependencyBlockedConfigPath = Join-Path $dependencyBlockedProject ".cicd/config.json"
    $dependencyBlockedConfig = Get-Content -LiteralPath $dependencyBlockedConfigPath -Raw | ConvertFrom-Json
    $dependencyBlockedConfig.pipeline.check = $true
    $dependencyBlockedConfig | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $dependencyBlockedConfigPath -Encoding utf8
    @{
        name="dependency-blocked-fixture"
        scripts=@{ lint="node lint.js" }
        dependencies=@{ "missing-package-for-smoke-test"="1.0.0" }
    } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $dependencyBlockedProject "package.json") -Encoding utf8
    Set-Content -LiteralPath (Join-Path $dependencyBlockedProject "index.js") -Value "const value = 1;" -Encoding utf8
    $dependencyBlockedOutput = & pwsh -NoProfile -File $scriptPath run -Approve -ProjectPath $dependencyBlockedProject 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -in @(1,3)) "JavaScript pipeline must fail closed when declared dependencies are absent; output: $dependencyBlockedOutput"
    Assert-True ($dependencyBlockedOutput -match "BLOCKED|missing-package-for-smoke-test") "JavaScript pipeline must expose the dependency block before npm execution; output: $dependencyBlockedOutput"
    $dependencyBlockedReportFile = Get-ChildItem -LiteralPath (Join-Path $dependencyBlockedProject ".cicd/reports") -Filter "*-run.json" -File | Select-Object -First 1
    Assert-True ($null -ne $dependencyBlockedReportFile) "blocked JavaScript pipeline must persist an execution report"
    $dependencyBlockedReport = Get-Content -LiteralPath $dependencyBlockedReportFile.FullName -Raw | ConvertFrom-Json
    Assert-True (@($dependencyBlockedReport.results | Where-Object { $_.id -eq "js-lint" -and $_.status -eq "BLOCKED" -and $_.summary -match "missing-package-for-smoke-test" }).Count -eq 1) "execution report must retain the precise missing JavaScript package finding"

    # With no diagnostic producer and no failed stage, the gate must be explicitly skipped, not passed.
    $skippedGateProject = Join-Path $tempRoot "skipped-gate-project"
    New-Item -ItemType Directory -Path $skippedGateProject | Out-Null
    & pwsh -NoProfile -File $scriptPath init -ProjectPath $skippedGateProject
    $skippedGateConfigPath = Join-Path $skippedGateProject ".cicd/config.json"
    $skippedGateConfig = Get-Content -LiteralPath $skippedGateConfigPath -Raw | ConvertFrom-Json
    $skippedGateConfig.pipeline.delivery = $true
    $skippedGateConfig | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $skippedGateConfigPath -Encoding utf8
    Set-Content -LiteralPath (Join-Path $skippedGateProject "app.txt") -Value "no diagnostic producers" -Encoding utf8
    $skippedGateOutput = & pwsh -NoProfile -File $scriptPath run -Approve -ProjectPath $skippedGateProject 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "pipeline with no quality producers may deliver while recording a skipped gate; output: $skippedGateOutput"
    $skippedGateReportFile = Get-ChildItem -LiteralPath (Join-Path $skippedGateProject ".cicd/reports") -Filter "*-run.json" -File | Select-Object -First 1
    $skippedGateReport = Get-Content -LiteralPath $skippedGateReportFile.FullName -Raw | ConvertFrom-Json
    Assert-True (-not $skippedGateReport.qualityGate.evaluated -and $skippedGateReport.qualityGate.status -eq "SKIPPED") "absence of producers must never be represented as a passed gate"

    Write-Host "Smoke tests: PASSED"
} finally {
    if (Test-Path -LiteralPath $tempRoot) { Remove-Item -LiteralPath $tempRoot -Recurse -Force }
}) "RuboCop rule IDs must satisfy the shared Quality Diagnostic contract"
    Assert-True ($rubocopFindings[2].severity -eq "info") "RuboCop info severity must remain info"
    $rubocopUnknownSeverityJson = ConvertTo-Json -Depth 6 -InputObject @{ files = @(@{ path = "lib/sample.rb"; offenses = @(@{ severity="notice"; message="unknown severity"; cop_name="Lint/Syntax" }) }) }
    $rubocopUnknownSeverity = ConvertFrom-CicdRubocopDiagnostics -Json $rubocopUnknownSeverityJson -ProjectRoot $tempRoot
    Assert-True (-not $rubocopUnknownSeverity.valid -and @($rubocopUnknownSeverity.diagnostics | Where-Object { $_.ruleId -eq "LINT_OUTPUT_INVALID" }).Count -eq 1) "unknown RuboCop severities must invalidate structured output"
    $rubocopInvalid = ConvertFrom-CicdRubocopDiagnostics -Json "{invalid-json" -ProjectRoot $tempRoot
    Assert-True (-not $rubocopInvalid.valid) "malformed RuboCop output must fail closed"
    $rubocopUnsafeJson = ConvertTo-Json -Depth 6 -InputObject @{ files = @(@{ path = "../outside.rb"; offenses = @(@{ severity="error"; message="unsafe"; cop_name="Lint/Syntax" }) }) }
    $rubocopUnsafe = ConvertFrom-CicdRubocopDiagnostics -Json $rubocopUnsafeJson -ProjectRoot $tempRoot
    Assert-True (-not $rubocopUnsafe.valid -and $rubocopUnsafe.diagnostics[0].ruleId -eq "LINT_DIAGNOSTIC_PATH_INVALID") "RuboCop paths outside the project must be rejected"


    $stylelintFixtureJson = ConvertTo-Json -Depth 8 -InputObject @(
        @{ source="styles/main.css"; warnings=@(
            @{ line=4; column=3; rule="color-no-invalid-hex"; severity="error"; text="Unexpected invalid hex color" },
            @{ line=7; column=1; rule="declaration-no-important"; severity="warning"; text="Unexpected !important" }
        ); deprecations=@(); invalidOptionWarnings=@() }
    )
    $stylelintFixture = ConvertFrom-CicdStylelintDiagnostics -Json $stylelintFixtureJson -ProjectRoot $tempRoot
    $stylelintFindings = @($stylelintFixture.diagnostics)
    Assert-True $stylelintFixture.valid "valid Stylelint JSON must parse"
    Assert-True ($stylelintFindings.Count -eq 2) "Stylelint parser must return every warning"
    Assert-True ($stylelintFindings[0].ruleId -eq "STYLELINT_COLOR_NO_INVALID_HEX" -and $stylelintFindings[0].severity -eq "error") "Stylelint must preserve rule identity and error severity"
    Assert-True ($stylelintFindings[0].file -eq "styles/main.css" -and $stylelintFindings[0].line -eq 4 -and $stylelintFindings[0].column -eq 3) "Stylelint must preserve safe source location"
    $stylelintUnknownSeverityJson = ConvertTo-Json -Depth 6 -InputObject @(@{ source="styles/main.css"; warnings=@(@{rule="color-no-invalid-hex";severity="critical";text="unknown severity"}) })
    $stylelintUnknownSeverity = ConvertFrom-CicdStylelintDiagnostics -Json $stylelintUnknownSeverityJson -ProjectRoot $tempRoot
    Assert-True (-not $stylelintUnknownSeverity.valid -and @($stylelintUnknownSeverity.diagnostics | Where-Object { $_.ruleId -eq "LINT_OUTPUT_INVALID" }).Count -eq 1) "unknown Stylelint severities must invalidate structured output"
    $stylelintInvalid = ConvertFrom-CicdStylelintDiagnostics -Json "{invalid-json" -ProjectRoot $tempRoot
    Assert-True (-not $stylelintInvalid.valid) "malformed Stylelint output must fail closed"
    $stylelintUnsafeJson = ConvertTo-Json -Depth 6 -InputObject @(@{ source="../outside.css"; warnings=@(@{rule="color-no-invalid-hex";severity="error";text="unsafe"}) })
    $stylelintUnsafe = ConvertFrom-CicdStylelintDiagnostics -Json $stylelintUnsafeJson -ProjectRoot $tempRoot
    Assert-True (-not $stylelintUnsafe.valid -and $stylelintUnsafe.diagnostics[0].ruleId -eq "LINT_DIAGNOSTIC_PATH_INVALID") "Stylelint paths outside the project must be rejected"

    $ruffEmpty = ConvertFrom-CicdRuffDiagnostics -Json "[]" -ProjectRoot $tempRoot
    Assert-True ($ruffEmpty.valid -and @($ruffEmpty.diagnostics).Count -eq 0) "empty Ruff output must be a valid clean result"
    $ruffInvalid = ConvertFrom-CicdRuffDiagnostics -Json "{invalid-json" -ProjectRoot $tempRoot
    Assert-True (-not $ruffInvalid.valid -and $ruffInvalid.diagnostics[0].ruleId -eq "LINT_OUTPUT_INVALID") "malformed Ruff output must fail closed"
    $ruffUnsafePathJson = ConvertTo-Json -InputObject @(
        @{ code="F401"; message="Unsafe path"; filename="../outside.py"; location=@{ row=1; column=1 } }
    ) -Depth 8
    $ruffUnsafePath = ConvertFrom-CicdRuffDiagnostics -Json $ruffUnsafePathJson -ProjectRoot $tempRoot
    Assert-True ($ruffUnsafePath.diagnostics[0].ruleId -eq "LINT_DIAGNOSTIC_PATH_INVALID") "Ruff paths outside the project must be rejected"
    $capabilityConfig = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
    $capabilityConfig.pipeline.check = $true
    $capabilityConfig.pipeline.test = $false
    $capabilityConfig.pipeline.build = $false
    $capabilityConfig.pipeline.security = $false
    $capabilityConfig.pipeline.delivery = $false
    $capabilityScopedPlan = Invoke-CicdPipeline -ProjectRoot $tempRoot -Config $capabilityConfig -CapabilityFilter @("lint") -EnableQualityGate:$false
    $scopedGoVet = $capabilityScopedPlan.plan.steps | Where-Object { $_.id -eq "go-vet" } | Select-Object -First 1
    $scopedPythonLint = $capabilityScopedPlan.plan.steps | Where-Object { $_.id -eq "python-lint" } | Select-Object -First 1
    $nonLintCheckSteps = @($capabilityScopedPlan.plan.steps | Where-Object { $_.category -eq "check" -and $_.capability -ne "lint" })
    Assert-True ($scopedPythonLint.status -in @("PLANNED", "BLOCKED")) "lint capability must remain selectable"
    Assert-True ($scopedGoVet.status -eq "SKIPPED") "lint-only flow must skip Go vet code analysis"
    Assert-True ($nonLintCheckSteps.Count -gt 0 -and @($nonLintCheckSteps | Where-Object { $_.status -in @("PLANNED", "BLOCKED", "NOT_IMPLEMENTED") }).Count -eq 0) "lint-only flow must exclude all non-lint check capabilities"
    if (-not $IsWindows) {
        $linkedArtifactProject = Join-Path $tempRoot "linked-artifact-project"
        $linkedArtifactOutside = Join-Path $tempRoot "linked-artifact-outside"
        New-Item -ItemType Directory -Path (Join-Path $linkedArtifactProject ".cicd") -Force | Out-Null
        New-Item -ItemType Directory -Path $linkedArtifactOutside | Out-Null
        New-Item -ItemType SymbolicLink -Path (Join-Path $linkedArtifactProject ".cicd/artifacts") -Target $linkedArtifactOutside | Out-Null
        $linkRejected = $false
        try { New-CicdSourceArtifact -ProjectRoot $linkedArtifactProject | Out-Null } catch {
            $linkRejected = $_.Exception.Message -match "symlink/junction"
        }
        Assert-True $linkRejected "source artifact creation must reject a linked artifacts directory"
        Assert-True (@(Get-ChildItem -LiteralPath $linkedArtifactOutside -Force).Count -eq 0) "artifact creation must not write through an artifacts symlink"
    }

    $syntheticPlanSteps = @(
        @{ id="quality-check"; category="check" },
        @{ id="quality-tests"; category="test" },
        @{ id="quality-security"; category="security" },
        @{ id="quality-build"; category="build" }
    )
    $syntheticPipelineResults = @(
        @{ id="quality-check"; status="FAILED"; summary="Lint command failed"; tool="ruff"; diagnostics=@($ruffFixtureDiagnostics[0]) },
        @{ id="quality-tests"; status="BLOCKED"; summary="Test runner missing"; tool="pytest" },
        @{ id="quality-security"; status="NOT_IMPLEMENTED"; summary="Security adapter unavailable"; tool="semgrep" },
        @{ id="quality-build"; status="FAILED"; summary="Build command failed"; tool="npm" }
    )
    $pipelineDiagnostics = @(Get-CicdPipelineQualityDiagnostics -Results $syntheticPipelineResults -PlanSteps $syntheticPlanSteps)
    Assert-True ($pipelineDiagnostics.Count -eq 5) "native findings and failed, blocked and unimplemented pipeline stages must become quality diagnostics"
    Assert-True (@($pipelineDiagnostics | Where-Object { $_.capability -eq "code-analysis" -and $_.severity -eq "error" }).Count -eq 1) "check failures must map to blocking code-analysis diagnostics"
    Assert-True (@($pipelineDiagnostics | Where-Object { $_.capability -eq "test" -and $_.severity -eq "error" }).Count -eq 1) "test failures must map to blocking test diagnostics"
    Assert-True (@($pipelineDiagnostics | Where-Object { $_.capability -eq "security" -and $_.severity -eq "error" }).Count -eq 1) "security failures must map to blocking security diagnostics"
    Assert-True (@($pipelineDiagnostics | Where-Object { $_.capability -eq "build" -and $_.severity -eq "error" }).Count -eq 1) "build failures must map to blocking build diagnostics"
    Assert-True (@($pipelineDiagnostics | Where-Object { $_.capability -eq "lint" -and $_.ruleId -eq "RUFF_F401" }).Count -eq 1) "native Ruff diagnostics must be included in the combined pipeline gate input"
    $pwshName = "pwsh"
    if ($IsWindows) { $pwshName = "pwsh.exe" }
    $pwsh = Join-Path $PSHOME $pwshName
    $successScript = Join-Path $tempRoot "process-success.ps1"
    $successScriptContent = @('Write-Output "runner-ok"', 'exit 0') -join [Environment]::NewLine
    Set-Content -LiteralPath $successScript -Value $successScriptContent -Encoding utf8
    $processOk = Invoke-CicdProcess -Executable $pwsh -Arguments @("-NoProfile", "-File", $successScript) -WorkingDirectory $tempRoot -TimeoutSeconds 15
    Assert-True (-not $processOk.timedOut) "process runner must not time out a short process"
    Assert-True ($processOk.exitCode -eq 0) "process runner must capture exit code 0"
    Assert-True ($processOk.stdout -match "runner-ok") "process runner must capture stdout"
    Assert-True ($processOk.durationMs -ge 0) "process runner must record duration"

    $failureScript = Join-Path $tempRoot "process-failure.ps1"
    $failureScriptContent = @('Write-Error "expected-error"', 'exit 7') -join [Environment]::NewLine
    Set-Content -LiteralPath $failureScript -Value $failureScriptContent -Encoding utf8
    $processFail = Invoke-CicdProcess -Executable $pwsh -Arguments @("-NoProfile", "-File", $failureScript) -WorkingDirectory $tempRoot -TimeoutSeconds 15
    Assert-True ($processFail.exitCode -ne 0) "process runner must preserve non-zero exit codes"
    Assert-True (-not [string]::IsNullOrEmpty($processFail.stderr)) "process runner must capture stderr"

    $timeoutScript = Join-Path $tempRoot "process-timeout.ps1"
    Set-Content -LiteralPath $timeoutScript -Value 'Start-Sleep -Seconds 5' -Encoding utf8
    $processTimeout = Invoke-CicdProcess -Executable $pwsh -Arguments @("-NoProfile", "-File", $timeoutScript) -WorkingDirectory $tempRoot -TimeoutSeconds 1
    Assert-True ($processTimeout.timedOut) "process runner must enforce timeout"

    $redacted = Protect-CicdOutput -Text "token=supersecret authorization: Bearer abcdefghijklmnop"
    Assert-True ($redacted -notmatch "supersecret|abcdefghijklmnop") "report output must redact common secrets"
    Assert-True (@(Get-CicdUpsAllowedAdapters).Count -eq 45) "UPS allowlist must load all canonical catalog adapters"
    Assert-True ((Get-CicdAdapter -StepId "python-tests" -ProjectRoot $tempRoot).tool -eq "pytest") "known adapter must resolve from canonical catalog"
    $javascriptAdapter = Get-CicdAdapter -StepId "js-tests" -ProjectRoot $tempRoot
    Assert-True ($javascriptAdapter.ecosystem -eq "javascript") "adapter must expose its declared ecosystem for dependency preflight"

    $stepScopedProject = Join-Path $tempRoot "step-scoped-dependency-preflight"
    New-Item -ItemType Directory -Path $stepScopedProject | Out-Null
    Set-Content -LiteralPath (Join-Path $stepScopedProject "package.json") -Value "{ invalid json" -Encoding utf8
    $pythonLintPreflight = Test-CicdAdapterDependencies -ProjectRoot $stepScopedProject -Ecosystem "python" -StepId "python-lint"
    Assert-True ($pythonLintPreflight.available) "Python Ruff lint must not be blocked by an unrelated malformed JavaScript manifest"
    $phpValidatePreflight = Test-CicdAdapterDependencies -ProjectRoot $stepScopedProject -Ecosystem "php" -StepId "php-build"
    Assert-True ($phpValidatePreflight.available) "Composer validate must not require vendor dependencies or parse unrelated manifests"
    foreach ($blockedStep in @(
        @{ ecosystem="python"; id="python-tests" },
        @{ ecosystem="python"; id="python-build" },
        @{ ecosystem="php"; id="php-lint" },
        @{ ecosystem="php"; id="php-tests" }
    )) {
        $unverifiedPreflight = Test-CicdAdapterDependencies -ProjectRoot $stepScopedProject -Ecosystem $blockedStep.ecosystem -StepId $blockedStep.id
        Assert-True (-not $unverifiedPreflight.available -and $unverifiedPreflight.reason -match "não são verificadas|não é verificada") "$($blockedStep.id) must be blocked until its ecosystem dependencies can be verified safely"
    }
    $unknownPythonStep = Test-CicdAdapterDependencies -ProjectRoot $stepScopedProject -Ecosystem "python" -StepId "python-custom"
    Assert-True (-not $unknownPythonStep.available -and $unknownPythonStep.reason -match "sem política") "unknown Python steps must fail closed"
    $unknownPhpStep = Test-CicdAdapterDependencies -ProjectRoot $stepScopedProject -Ecosystem "php" -StepId "php-custom"
    Assert-True (-not $unknownPhpStep.available -and $unknownPhpStep.reason -match "sem política") "unknown PHP steps must fail closed"
    $unknownJavaScriptStep = Test-CicdAdapterDependencies -ProjectRoot $stepScopedProject -Ecosystem "javascript" -StepId "js-custom"
    Assert-True (-not $unknownJavaScriptStep.available -and $unknownJavaScriptStep.reason -match "sem política") "unknown JavaScript steps must fail closed instead of inheriting a generic dependency policy"

    $dependencyProject = Join-Path $tempRoot "dependency-preflight"
    New-Item -ItemType Directory -Path $dependencyProject | Out-Null
    @{ name="no-dependencies"; scripts=@{ test="node test.js" } } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $dependencyProject "package.json") -Encoding utf8
    $noDependencyCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True ($noDependencyCheck.available) "JavaScript project without declared packages must not require node_modules"

    @{ name="optional-only"; optionalDependencies=@{ "optional-package"="^1.0.0" } } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $dependencyProject "package.json") -Encoding utf8
    $optionalOnlyCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True ($optionalOnlyCheck.available) "optionalDependencies must be shape-validated but must not block when absent from node_modules"

    @{ name="no-dependencies"; scripts=@{ test="node test.js" } } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $dependencyProject "package.json") -Encoding utf8

    foreach ($invalidManifest in @(
        @{ name="object-spec"; dependencies=@{ "safe-package"=@{ version="1.0.0" } } },
        @{ name="blank-spec"; devDependencies=@{ "safe-package"=" " } },
        @{ name="numeric-optional-spec"; optionalDependencies=@{ "optional-package"=1 } },
        @{ name="invalid-package-name"; dependencies=@{ "../outside"="1.0.0" } }
    )) {
        $invalidManifest | ConvertTo-Json -Depth 5 |
            Set-Content -LiteralPath (Join-Path $dependencyProject "package.json") -Encoding utf8
        $invalidManifestCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
        Assert-True (-not $invalidManifestCheck.available) "malformed dependency names/specifications must fail preflight closed"
    }

    @{ name="missing-dependencies"; dependencies=@{ "safe-package"="1.0.0"; "@types/node"="22.0.0" }; devDependencies=@{ "test-runner"="2.0.0" } } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $dependencyProject "package.json") -Encoding utf8
    $missingDependencyCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True (-not $missingDependencyCheck.available -and $missingDependencyCheck.reason -match "node_modules") "declared JavaScript dependencies without node_modules must be blocked before execution"

    $modulesFixture = Join-Path $dependencyProject "node_modules"
    New-Item -ItemType Directory -Path $modulesFixture | Out-Null
    $emptyModulesCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True (-not $emptyModulesCheck.available -and $emptyModulesCheck.reason -match "safe-package|test-runner|@types/node") "an empty node_modules directory must not satisfy declared dependencies"

    foreach ($packageName in @("safe-package", "test-runner", "@types/node")) {
        $packageFixture = Join-Path $modulesFixture ($packageName.Replace('/', [System.IO.Path]::DirectorySeparatorChar))
        New-Item -ItemType Directory -Path $packageFixture -Force | Out-Null
        @{ name=$packageName; version="1.0.0" } |
            ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $packageFixture "package.json") -Encoding utf8
    }
    $availableDependencyCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True ($availableDependencyCheck.available) "all direct required packages, including scoped packages, with local manifests must satisfy the presence preflight"

    @{ name="different-package"; version="1.0.0" } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $modulesFixture "safe-package/package.json") -Encoding utf8
    $mismatchedInstalledPackageCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True (-not $mismatchedInstalledPackageCheck.available -and $mismatchedInstalledPackageCheck.reason -match "safe-package") "an installed package manifest must identify the exact declared package name"
    @{ name="safe-package"; version="1.0.0" } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $modulesFixture "safe-package/package.json") -Encoding utf8

    Set-Content -LiteralPath (Join-Path $modulesFixture "safe-package/package.json") -Value "{ invalid json" -Encoding utf8
    $malformedInstalledPackageCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True (-not $malformedInstalledPackageCheck.available -and $malformedInstalledPackageCheck.reason -match "Não foi possível validar") "malformed installed package manifests must fail closed"
    @{ name="safe-package"; version="1.0.0" } | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $modulesFixture "safe-package/package.json") -Encoding utf8

    Remove-Item -LiteralPath (Join-Path $modulesFixture "test-runner") -Recurse -Force
    $partialModulesCheck = Test-CicdAdapterDependencies -ProjectRoot $dependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True (-not $partialModulesCheck.available -and $partialModulesCheck.reason -match "test-runner") "a partially populated node_modules directory must be blocked"

    $malformedDependencyProject = Join-Path $tempRoot "malformed-dependency-preflight"
    New-Item -ItemType Directory -Path $malformedDependencyProject | Out-Null
    Set-Content -LiteralPath (Join-Path $malformedDependencyProject "package.json") -Value "{ invalid json" -Encoding utf8
    $malformedDependencyCheck = Test-CicdAdapterDependencies -ProjectRoot $malformedDependencyProject -Ecosystem "javascript" -StepId "js-tests"
    Assert-True (-not $malformedDependencyCheck.available) "malformed package manifests must fail dependency preflight closed"
    Assert-True ((Get-CicdAdapter -StepId "go-tests" -ProjectRoot $tempRoot).arguments -join " " -eq "test ./...") "Go test adapter must use canonical test command"
    Assert-True ((Get-CicdAdapter -StepId "rust-tests" -ProjectRoot $tempRoot).arguments -join " " -eq "test --workspace") "Rust test adapter must target workspace"
    Assert-True ((Get-CicdAdapter -StepId "dotnet-tests" -ProjectRoot $tempRoot).arguments -join " " -eq "test") ".NET test adapter must use dotnet test"
    Assert-True ((Get-CicdAdapter -StepId "java-tests" -ProjectRoot $tempRoot).tool -eq "mvn") "Java adapter must select Maven from pom.xml"
    $gradleProject = Join-Path $tempRoot "gradle-project"
    New-Item -ItemType Directory -Path $gradleProject | Out-Null
    Set-Content -LiteralPath (Join-Path $gradleProject "build.gradle.kts") -Value "plugins {}" -Encoding utf8
    Assert-True ((Get-CicdAdapter -StepId "java-tests" -ProjectRoot $gradleProject).tool -eq "gradle") "Java adapter must select Gradle when Maven marker is absent"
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

    # Quality Gate CLI: normalized diagnostics are evaluated fail-closed without running project code.
    $qualityDirectory = Join-Path $tempRoot ".cicd/quality"
    New-Item -ItemType Directory -Path $qualityDirectory -Force | Out-Null
    $qualityDiagnosticsPath = Join-Path $qualityDirectory "diagnostics.json"
    $qualityPolicyPath = Join-Path $tempRoot ".cicd/quality-gate-policy.json"
    $qualityReportPath = Join-Path $qualityDirectory "quality-gate-result.json"
    $qualityPolicy = @{ schemaVersion="1.0"; blockOn=@("error"); failOnInvalidDiagnostics=$true }
    $qualityPolicy | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $qualityPolicyPath -Encoding utf8
    $qualityDiagnostics = @(
        @{ schemaVersion="1.0"; capability="structure"; ruleId="STRUCTURE_REQUIRED_FILE"; severity="warning"; message="README optional"; file="README.md"; tool="smoke" },
        @{ schemaVersion="1.0"; capability="lint"; ruleId="LINT_FIXTURE_ERROR"; severity="error"; message="Fixture error"; file="src/main.ts"; line=3; tool="smoke" }
    )
    $qualityDiagnostics | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $qualityDiagnosticsPath -Encoding utf8
    $qualityOutput = & pwsh -NoProfile -File $scriptPath quality-gate -ProjectPath $tempRoot -QualityDiagnosticsPath $qualityDiagnosticsPath -QualityGatePolicyPath $qualityPolicyPath -QualityGateReportPath $qualityReportPath 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 1) "quality gate must block configured error severity; output: $qualityOutput"
    Assert-True ($qualityOutput -match "BLOCKED") "quality gate must report blocked state; output: $qualityOutput"
    Assert-True (Test-Path -LiteralPath $qualityReportPath) "quality gate must persist an auditable result"
    $qualityResult = Get-Content -LiteralPath $qualityReportPath -Raw | ConvertFrom-Json
    Assert-True (-not $qualityResult.passed) "quality gate result must not pass with blocking errors"
    Assert-True ($qualityResult.counts.error -eq 1 -and $qualityResult.counts.warning -eq 1) "quality gate must count severities"

    $qualityDiagnostics = @(@{ schemaVersion="1.0"; capability="lint"; ruleId="LINT_SUPPRESSED"; severity="error"; message="Temporarily accepted"; file="src/main.ts"; suppression=@{ reason="Tracked remediation"; expiresAt=(Get-Date).ToUniversalTime().AddDays(1).ToString("yyyy-MM-ddTHH:mm:ss.fffZ") } })
    $qualityDiagnostics | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $qualityDiagnosticsPath -Encoding utf8
    $suppressedOutput = & pwsh -NoProfile -File $scriptPath quality-gate -ProjectPath $tempRoot -QualityDiagnosticsPath $qualityDiagnosticsPath -QualityGatePolicyPath $qualityPolicyPath -QualityGateReportPath $qualityReportPath 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "quality gate must honor an explicit unexpired suppression; output: $suppressedOutput"
    $qualityResult = Get-Content -LiteralPath $qualityReportPath -Raw | ConvertFrom-Json
    Assert-True ($qualityResult.passed -and $qualityResult.suppressedCount -eq 1) "unexpired suppression must be visible and non-blocking"

    $qualityDiagnostics = @(@{ schemaVersion="9.9"; capability="lint"; ruleId="bad"; severity="error"; message="Malformed"; file="../outside.ts" })
    $qualityDiagnostics | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $qualityDiagnosticsPath -Encoding utf8
    $invalidOutput = & pwsh -NoProfile -File $scriptPath quality-gate -ProjectPath $tempRoot -QualityDiagnosticsPath $qualityDiagnosticsPath -QualityGatePolicyPath $qualityPolicyPath -QualityGateReportPath $qualityReportPath 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 1) "quality gate must fail closed for malformed diagnostics; output: $invalidOutput"
    $qualityResult = Get-Content -LiteralPath $qualityReportPath -Raw | ConvertFrom-Json
    Assert-True ($qualityResult.invalidDiagnosticIndexes.Count -eq 1) "invalid diagnostic indexes must be reported"

    # PowerShell validation must match the shared contract for optional metadata.
    $qualityDiagnostics = @(
        @{ schemaVersion="1.0"; capability="lint"; ruleId="LINT_BAD_HELP_URI"; severity="warning"; message="Bad URI"; helpUri="http://example.test/help" },
        @{ schemaVersion="1.0"; capability="lint"; ruleId="LINT_EMPTY_TOOL_VERSION"; severity="warning"; message="Empty tool version"; toolVersion="" }
        @{ schemaVersion="1.0"; capability="build"; ruleId="BUILD_INFORMATION"; severity="info"; message="Build metadata is valid." }
    )
    $qualityDiagnostics | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $qualityDiagnosticsPath -Encoding utf8
    $metadataOutput = & pwsh -NoProfile -File $scriptPath quality-gate -ProjectPath $tempRoot -QualityDiagnosticsPath $qualityDiagnosticsPath -QualityGatePolicyPath $qualityPolicyPath -QualityGateReportPath $qualityReportPath 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 1) "quality gate must reject invalid optional metadata; output: $metadataOutput"
    $qualityResult = Get-Content -LiteralPath $qualityReportPath -Raw | ConvertFrom-Json
    Assert-True ($qualityResult.invalidDiagnosticIndexes.Count -eq 2) "invalid optional metadata must be reported for each diagnostic"

    # Pipeline integration: run-scoped diagnostics must gate delivery and ignore stale shared files.
    $qualityRunProject = Join-Path $tempRoot "quality-run-project"
    New-Item -ItemType Directory -Path $qualityRunProject | Out-Null
    & pwsh -NoProfile -File $scriptPath init -ProjectPath $qualityRunProject
    $qualityRunConfigPath = Join-Path $qualityRunProject ".cicd/config.json"
    $qualityRunConfig = Get-Content -LiteralPath $qualityRunConfigPath -Raw | ConvertFrom-Json
    $qualityRunConfig.pipeline.delivery = $true
    $qualityRunConfig | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $qualityRunConfigPath -Encoding utf8
    Set-Content -LiteralPath (Join-Path $qualityRunProject "app.txt") -Value "pipeline fixture" -Encoding utf8
    $qualityRunRulesPath = Join-Path $qualityRunProject ".cicd/structure.rules.json"
    @{ schemaVersion="1.0"; requiredFiles=@("README.md"); requiredDirectories=@(); forbiddenPaths=@() } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $qualityRunRulesPath -Encoding utf8

    $blockedRunOutput = & pwsh -NoProfile -File $scriptPath run -Approve -ProjectPath $qualityRunProject 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 3) "pipeline must return blocked when the Quality Gate rejects structure findings; output: $blockedRunOutput"
    $qualityRunReports = @(Get-ChildItem -LiteralPath (Join-Path $qualityRunProject ".cicd/reports") -Filter "*-run.json" -File)
    Assert-True ($qualityRunReports.Count -eq 1) "blocked pipeline must persist a run report"
    $blockedRunReport = Get-Content -LiteralPath $qualityRunReports[0].FullName -Raw | ConvertFrom-Json
    Assert-True ($blockedRunReport.qualityGate.evaluated -and $blockedRunReport.qualityGate.blocked) "run report must record the blocking gate decision"
    Assert-True (@($blockedRunReport.results | Where-Object { $_.id -eq "quality-gate" -and $_.capability -eq "quality-gate" }).Count -eq 1) "run report must classify the Quality Gate result explicitly"
    Assert-True (@($blockedRunReport.results | Where-Object { $_.id -eq "delivery-source-archive" -and $_.capability -eq "delivery" }).Count -eq 1) "run report must preserve delivery capability for its result"
    Assert-True (@($blockedRunReport.results | Where-Object { $_.id -ne "quality-gate" -and [string]::IsNullOrWhiteSpace([string]$_.capability) }).Count -eq 0) "every pipeline result must carry its planned capability"
    Assert-True (@($blockedRunReport.results | Where-Object { $_.id -eq "delivery-source-archive" -and $_.status -eq "BLOCKED" }).Count -eq 1) "Quality Gate must block source archive delivery"
    $firstRunId = [string]$blockedRunReport.runId
    $firstRunDiagnostics = Join-Path $qualityRunProject (".cicd/runs/" + $firstRunId + "/quality/diagnostics.json")
    Assert-True (Test-Path -LiteralPath $firstRunDiagnostics) "pipeline diagnostics must be stored in a run-specific directory"
    Assert-True ($blockedRunReport.qualityGate.diagnosticsPath -eq $firstRunDiagnostics) "run report must link to its own diagnostics file"
    Assert-True (Test-Path -LiteralPath $blockedRunReport.qualityGate.reportPath) "run report must link to the gate result file"
    Assert-True (-not (Test-Path -LiteralPath (Join-Path $qualityRunProject ".cicd/artifacts"))) "blocked gate must prevent artifact directory creation"

    Set-Content -LiteralPath (Join-Path $qualityRunProject "README.md") -Value "valid project" -Encoding utf8
    $legacyQualityDirectory = Join-Path $qualityRunProject ".cicd/quality"
    New-Item -ItemType Directory -Path $legacyQualityDirectory -Force | Out-Null
    @{ schemaVersion="1.0"; capability="lint"; ruleId="STALE_BLOCKING_ERROR"; severity="error"; message="Stale finding"; file="app.txt" } |
        ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $legacyQualityDirectory "diagnostics.json") -Encoding utf8

    $passingRunOutput = & pwsh -NoProfile -File $scriptPath run -Approve -ProjectPath $qualityRunProject 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "pipeline must pass using fresh diagnostics and ignore stale shared diagnostics; output: $passingRunOutput"
    $qualityRunReports = @(Get-ChildItem -LiteralPath (Join-Path $qualityRunProject ".cicd/reports") -Filter "*-run.json" -File)
    Assert-True ($qualityRunReports.Count -eq 2) "each pipeline execution must persist its own report"
    $passingRunReport = $null
    foreach ($candidateReportFile in $qualityRunReports) {
        $candidateReport = Get-Content -LiteralPath $candidateReportFile.FullName -Raw | ConvertFrom-Json
        if ($candidateReport.runId -ne $firstRunId) { $passingRunReport = $candidateReport }
    }
    Assert-True ($null -ne $passingRunReport) "second execution report must have a distinct RunId"
    Assert-True ($passingRunReport.qualityGate.evaluated -and -not $passingRunReport.qualityGate.blocked) "valid current-run diagnostics must pass the gate"
    $secondRunDiagnostics = Join-Path $qualityRunProject (".cicd/runs/" + $passingRunReport.runId + "/quality/diagnostics.json")
    $secondDiagnostics = @(Get-Content -LiteralPath $secondRunDiagnostics -Raw | ConvertFrom-Json)
    Assert-True ($secondDiagnostics.Count -eq 0) "fresh diagnostics must not inherit findings from prior or shared files"
    Assert-True (@(Get-ChildItem -LiteralPath (Join-Path $qualityRunProject ".cicd/artifacts") -Filter "*.zip" -File).Count -eq 1) "passing gate must allow source artifact delivery"

    # A failed or unavailable analysis adapter must also block delivery through the same gate, even without structure rules.
    Remove-Item -LiteralPath $qualityRunRulesPath -Force
    $qualityRunConfig.pipeline.check = $true
    $qualityRunConfig | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $qualityRunConfigPath -Encoding utf8
    Set-Content -LiteralPath (Join-Path $qualityRunProject "sample.py") -Value "import os" -Encoding utf8
    $failedStageOutput = & pwsh -NoProfile -File $scriptPath run -Approve -ProjectPath $qualityRunProject 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -in @(1,3)) "failed or unavailable analysis stage must fail the pipeline; output: $failedStageOutput"
    $qualityRunReports = @(Get-ChildItem -LiteralPath (Join-Path $qualityRunProject ".cicd/reports") -Filter "*-run.json" -File)
    Assert-True ($qualityRunReports.Count -eq 3) "pipeline must persist the failed-stage report"
    $failedStageReport = $null
    foreach ($candidateReportFile in $qualityRunReports) {
        $candidateReport = Get-Content -LiteralPath $candidateReportFile.FullName -Raw | ConvertFrom-Json
        if ($candidateReport.runId -ne $firstRunId -and $candidateReport.runId -ne $passingRunReport.runId) { $failedStageReport = $candidateReport }
    }
    Assert-True ($null -ne $failedStageReport -and $failedStageReport.qualityGate.blocked) "failed analysis must be represented as a blocking gate decision"
    $failedStageDiagnostics = @(Get-Content -LiteralPath $failedStageReport.qualityGate.diagnosticsPath -Raw | ConvertFrom-Json)
    Assert-True (@($failedStageDiagnostics | Where-Object { $_.capability -eq "lint" -and $_.severity -eq "error" }).Count -ge 1) "pipeline gate diagnostics must preserve the selected adapter capability"
    Assert-True (@($failedStageReport.results | Where-Object { $_.id -eq "delivery-source-archive" -and $_.status -eq "BLOCKED" }).Count -eq 1) "failed analysis must block source archive delivery"
    Assert-True (@(Get-ChildItem -LiteralPath (Join-Path $qualityRunProject ".cicd/artifacts") -Filter "*.zip" -File).Count -eq 1) "blocked analysis must not create another source artifact"

    # A JavaScript pipeline with declared dependencies and no installed packages must block before npm starts.
    $dependencyBlockedProject = Join-Path $tempRoot "dependency-blocked-project"
    New-Item -ItemType Directory -Path $dependencyBlockedProject | Out-Null
    & pwsh -NoProfile -File $scriptPath init -ProjectPath $dependencyBlockedProject
    $dependencyBlockedConfigPath = Join-Path $dependencyBlockedProject ".cicd/config.json"
    $dependencyBlockedConfig = Get-Content -LiteralPath $dependencyBlockedConfigPath -Raw | ConvertFrom-Json
    $dependencyBlockedConfig.pipeline.check = $true
    $dependencyBlockedConfig | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $dependencyBlockedConfigPath -Encoding utf8
    @{
        name="dependency-blocked-fixture"
        scripts=@{ lint="node lint.js" }
        dependencies=@{ "missing-package-for-smoke-test"="1.0.0" }
    } | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $dependencyBlockedProject "package.json") -Encoding utf8
    Set-Content -LiteralPath (Join-Path $dependencyBlockedProject "index.js") -Value "const value = 1;" -Encoding utf8
    $dependencyBlockedOutput = & pwsh -NoProfile -File $scriptPath run -Approve -ProjectPath $dependencyBlockedProject 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -in @(1,3)) "JavaScript pipeline must fail closed when declared dependencies are absent; output: $dependencyBlockedOutput"
    Assert-True ($dependencyBlockedOutput -match "BLOCKED|missing-package-for-smoke-test") "JavaScript pipeline must expose the dependency block before npm execution; output: $dependencyBlockedOutput"
    $dependencyBlockedReportFile = Get-ChildItem -LiteralPath (Join-Path $dependencyBlockedProject ".cicd/reports") -Filter "*-run.json" -File | Select-Object -First 1
    Assert-True ($null -ne $dependencyBlockedReportFile) "blocked JavaScript pipeline must persist an execution report"
    $dependencyBlockedReport = Get-Content -LiteralPath $dependencyBlockedReportFile.FullName -Raw | ConvertFrom-Json
    Assert-True (@($dependencyBlockedReport.results | Where-Object { $_.id -eq "js-lint" -and $_.status -eq "BLOCKED" -and $_.summary -match "missing-package-for-smoke-test" }).Count -eq 1) "execution report must retain the precise missing JavaScript package finding"

    # With no diagnostic producer and no failed stage, the gate must be explicitly skipped, not passed.
    $skippedGateProject = Join-Path $tempRoot "skipped-gate-project"
    New-Item -ItemType Directory -Path $skippedGateProject | Out-Null
    & pwsh -NoProfile -File $scriptPath init -ProjectPath $skippedGateProject
    $skippedGateConfigPath = Join-Path $skippedGateProject ".cicd/config.json"
    $skippedGateConfig = Get-Content -LiteralPath $skippedGateConfigPath -Raw | ConvertFrom-Json
    $skippedGateConfig.pipeline.delivery = $true
    $skippedGateConfig | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $skippedGateConfigPath -Encoding utf8
    Set-Content -LiteralPath (Join-Path $skippedGateProject "app.txt") -Value "no diagnostic producers" -Encoding utf8
    $skippedGateOutput = & pwsh -NoProfile -File $scriptPath run -Approve -ProjectPath $skippedGateProject 2>&1 | Out-String
    Assert-True ($LASTEXITCODE -eq 0) "pipeline with no quality producers may deliver while recording a skipped gate; output: $skippedGateOutput"
    $skippedGateReportFile = Get-ChildItem -LiteralPath (Join-Path $skippedGateProject ".cicd/reports") -Filter "*-run.json" -File | Select-Object -First 1
    $skippedGateReport = Get-Content -LiteralPath $skippedGateReportFile.FullName -Raw | ConvertFrom-Json
    Assert-True (-not $skippedGateReport.qualityGate.evaluated -and $skippedGateReport.qualityGate.status -eq "SKIPPED") "absence of producers must never be represented as a passed gate"

    Write-Host "Smoke tests: PASSED"
} finally {
    if (Test-Path -LiteralPath $tempRoot) { Remove-Item -LiteralPath $tempRoot -Recurse -Force }
}