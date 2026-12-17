 [CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet("version", "init", "detect", "status", "validate-config", "plan", "run", "discover-projects", "run-workspaces", "history", "export-report", "inspect-ups", "lint", "execute-capability", "inspect-structure", "quality-gate", "help")]
    [string]$Command = "help",
    [switch]$Approve,
    [ValidateRange(1, 86400)][int]$TimeoutSeconds = 600,
    [string]$ProjectPath = ".",
    [ValidateSet("lint", "code-analysis", "build", "test", "security")][string]$Capability,
    [ValidateSet("Text", "Json")][string]$OutputFormat = "Text",
    [string]$ReportPath,
    [string]$UpsPath = ".cicd/pipeline.ups.json",
    [string]$StructureRulesPath = ".cicd/structure.rules.json",
    [string]$QualityDiagnosticsPath = ".cicd/quality/diagnostics.json",
    [string]$QualityGatePolicyPath = ".cicd/quality-gate-policy.json",
    [string]$QualityGateReportPath = ".cicd/quality/quality-gate-result.json",
    [ValidateSet("html","markdown")][string]$ReportFormat = "html"
)
Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"
$script:ToolRoot = $PSScriptRoot
if ([System.IO.Path]::IsPathRooted($ProjectPath)) {
    $script:ProjectRoot = [System.IO.Path]::GetFullPath($ProjectPath)
} else {
    $script:ProjectRoot = [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path $ProjectPath))
}
$script:CicdRoot = Join-Path $script:ProjectRoot ".cicd"
$script:ConfigPath = Join-Path $script:CicdRoot "config.json"
$script:Version = "0.5.0-dev"
. (Join-Path $script:ToolRoot "Core/Logger.ps1")
. (Join-Path $script:ToolRoot "Core/Result.ps1")
. (Join-Path $script:ToolRoot "Modules/Config/Config.ps1")
. (Join-Path $script:ToolRoot "Modules/Detector/Detector.ps1")
. (Join-Path $script:ToolRoot "Modules/Engine/Plan.ps1")
. (Join-Path $script:ToolRoot "Modules/Adapters/Registry.ps1")
. (Join-Path $script:ToolRoot "Core/Process.ps1")
. (Join-Path $script:ToolRoot "Core/Report.ps1")
. (Join-Path $script:ToolRoot "Modules/Engine/Executor.ps1")
. (Join-Path $script:ToolRoot "Modules/Engine/Workspace.ps1")
. (Join-Path $script:ToolRoot "Modules/Engine/Ups.ps1")
. (Join-Path $script:ToolRoot "Modules/Engine/StructureAudit.ps1")
. (Join-Path $script:ToolRoot "Modules/Engine/QualityGate.ps1")
function Show-Help {
@"
Universal CI/CD $script:Version
Uso: pwsh ./cicd.ps1 <comando> [-ProjectPath <diretório>]
  version          Exibe a versão
  init             Cria configuração sem sobrescrever
  detect           Detecta tecnologias e apresenta evidências
  validate-config  Valida a configuração local
  plan             Gera plano de pipeline sem executar comandos
  run              Executa etapas allowlisted (exige -Approve)
  lint             Planeja/executa somente adaptadores com capability lint (exige -Approve para executar)
  execute-capability Executa somente uma capability allowlisted (exige -Capability e -Approve para executar)
  -Capability      lint, code-analysis, build, test ou security (nunca delivery)
  discover-projects Localiza projetos em um workspace/monorepo
  run-workspaces   Planeja ou executa projetos encontrados
  history          Lista o histórico de execuções
  export-report    Exporta relatório para HTML ou Markdown
  inspect-ups      Inspeciona UPS v1 sem executar etapas
  inspect-structure Audita estrutura do projeto em modo somente leitura
  quality-gate     Avalia diagnósticos normalizados contra política fail-closed
  -ProjectPath     Diretório do projeto-alvo (padrão: diretório atual)
  status           Exibe estado da configuração e relatórios
  help             Exibe esta ajuda
"@
}
function Initialize-Project {
    $created = Initialize-CicdConfig -Path $script:ConfigPath -ProjectRoot $script:ProjectRoot
    if ($created) { Write-CicdLog -Level WARN -Message "Nenhum pipeline foi habilitado automaticamente." }
    $qualityPolicyPath = Join-Path $script:CicdRoot "quality-gate-policy.json"
    if (-not (Test-Path -LiteralPath $qualityPolicyPath)) {
        $defaultPolicy = [ordered]@{ schemaVersion="1.0"; blockOn=@("error"); failOnInvalidDiagnostics=$true }
        $defaultPolicy | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $qualityPolicyPath -Encoding utf8
        Write-CicdLog -Level INFO -Message "Política Quality Gate padrão criada: $qualityPolicyPath"
    }
}
function Invoke-Detection {
    $exclude = @(".git", ".cicd", "node_modules", ".venv", "venv", "bin", "obj", "dist", "build", "target")
    if (Test-Path -LiteralPath $script:ConfigPath) {
        $config = Get-CicdConfig -Path $script:ConfigPath
        if ($config.detection.excludeDirectories) { $exclude = @($config.detection.excludeDirectories) }
        if (-not $config.detection.enabled) {
            Write-CicdLog -Level WARN -Message "Detecção desabilitada em .cicd/config.json."
            return
        }
    }
    $result = Get-CicdDetection -ProjectRoot $script:ProjectRoot -ExcludeDirectories $exclude
    Write-CicdLog -Level INFO -Message "Arquivos analisados: $($result.fileCount)"
    if ($result.technologies.Count -eq 0) {
        Write-CicdLog -Level WARN -Message "Nenhuma tecnologia reconhecida pelos marcadores básicos."
    } else {
        Write-Host "Tecnologias identificadas:"
        $result.technologies | ForEach-Object { Write-Host "  - $_" }
    }
    if ($result.evidence.Count -gt 0) {
        Write-Host "Evidências:"
        $result.evidence | Select-Object -First 20 | ForEach-Object { Write-Host "  - $_" }
        if ($result.evidence.Count -gt 20) { Write-Host "  ... e mais $($result.evidence.Count - 20) arquivo(s)" }
    }
    Write-Host "Atenção: identificação não significa suporte funcional a testes ou builds."
}
function Invoke-ConfigValidation {
    $config = Get-CicdConfig -Path $script:ConfigPath
    Write-CicdLog -Level INFO -Message "Configuração válida (schema $($config.schemaVersion))."
}
function Invoke-Plan {
    $config = Get-CicdConfig -Path $script:ConfigPath
    $plan = Get-CicdExecutionPlan -ProjectRoot $script:ProjectRoot -Config $config
    $path = Save-CicdExecutionPlan -Plan $plan -ProjectRoot $script:ProjectRoot
    Write-CicdLog -Level INFO -Message "Plano gerado: $path"
    Write-Host "Tecnologias: $($plan.technologies -join ', ')"
    Write-Host "Etapas:"
    foreach ($step in $plan.steps) {
        Write-Host ("  [{0}] {1} — {2}" -f $step.status, $step.name, $step.reason)
    }
    Write-Host "Execução realizada: não"
    Write-Host "Aprovação necessária antes de qualquer execução futura: sim"
}
function Invoke-Run {
    $config = Get-CicdConfig -Path $script:ConfigPath
    $execution = Invoke-CicdPipeline -ProjectRoot $script:ProjectRoot -Config $config -Approve:$Approve -TimeoutSeconds $TimeoutSeconds
    if (-not $execution.approved) {
        Write-CicdLog -Level WARN -Message "Modo de simulação: nenhuma etapa foi executada. Use -Approve após revisar o plano."
        foreach ($result in $execution.results) { Write-Host ("  [{0}] {1}" -f $result.status, $result.name) }
        return
    }
    foreach ($result in $execution.results) {
        Write-Host ("  [{0}] {1} — {2}" -f $result.status, $result.name, $result.summary)
    }
    if ($execution.exitCode -ne 0) { exit $execution.exitCode }
}
function Invoke-Lint {
    $config = Get-CicdConfig -Path $script:ConfigPath
    # The lint command is a focused view over the existing allowlisted check adapters.
    # It deliberately disables tests, builds, security scans and delivery.
    $config.pipeline.check = $true
    $config.pipeline.test = $false
    $config.pipeline.build = $false
    $config.pipeline.security = $false
    $config.pipeline.delivery = $false
    $execution = Invoke-CicdPipeline -ProjectRoot $script:ProjectRoot -Config $config -Approve:$Approve -EnableQualityGate:$false -CapabilityFilter @("lint") -TimeoutSeconds $TimeoutSeconds
    Write-Host "Universal CI/CD — Lint (capability: lint)"
    if (-not $execution.approved) {
        Write-CicdLog -Level WARN -Message "Plano somente leitura: nenhuma ferramenta foi executada. Revise e use -Approve para executar."
        foreach ($step in $execution.plan.steps | Where-Object { $_.category -eq "check" }) {
            Write-Host ("  [{0}] {1} — {2}" -f $step.status, $step.name, $step.reason)
        }
        Write-Host "Execução realizada: não"
        return
    }
    if ($execution.reportPath) { Write-Host "Relatório: $($execution.reportPath)" }
    foreach ($result in $execution.results | Where-Object { $_.id -notin @("security", "delivery-source-archive") }) {
        Write-Host ("  [{0}] {1} — {2}" -f $result.status, $result.name, $result.summary)
        $diagnosticsProperty = $result.PSObject.Properties["diagnostics"]
        if ($null -ne $diagnosticsProperty) {
            foreach ($diagnostic in @($diagnosticsProperty.Value)) {
                $fileProperty = $diagnostic.PSObject.Properties["file"]
                $lineProperty = $diagnostic.PSObject.Properties["line"]
                $columnProperty = $diagnostic.PSObject.Properties["column"]
                $location = if ($null -ne $fileProperty) { [string]$fileProperty.Value } else { "(sem arquivo)" }
                if ($null -ne $lineProperty) { $location += ":" + [string]$lineProperty.Value }
                if ($null -ne $columnProperty) { $location += ":" + [string]$columnProperty.Value }
                Write-Host ("      [{0}] {1} {2} — {3}" -f $diagnostic.severity, $location, $diagnostic.ruleId, $diagnostic.message)
            }
        }
    }
    Write-Host "Relatório: $($execution.reportPath)"
    if ($execution.exitCode -ne 0) { exit $execution.exitCode }
}

function Invoke-Capability {
    if ([string]::IsNullOrWhiteSpace($Capability)) {
        throw "O comando execute-capability exige -Capability."
    }
    $config = Get-CicdConfig -Path $script:ConfigPath
    # Keep stage switches narrow; CapabilityFilter is the second, independent guard.
    $config.pipeline.check = $Capability -in @("lint", "code-analysis")
    $config.pipeline.test = $Capability -eq "test"
    $config.pipeline.build = $Capability -eq "build"
    $config.pipeline.security = $Capability -eq "security"
    $config.pipeline.delivery = $false
    # Host integrations request a strict JSON envelope. Suppress PowerShell's
    # information stream so stdout contains exactly one machine-readable document.
    $execution = Invoke-CicdPipeline -ProjectRoot $script:ProjectRoot -Config $config -Approve:$Approve -EnableQualityGate:$false -CapabilityFilter @($Capability) -TimeoutSeconds $TimeoutSeconds 6>$null
    if ($OutputFormat -eq "Json") {
        $capabilityResults = @($execution.results | Where-Object { $_.capability -eq $Capability })
        $performedResults = @($capabilityResults | Where-Object { $_.status -in @("PASSED", "FAILED", "BLOCKED", "NOT_IMPLEMENTED") })
        $diagnostics = @(Get-CicdPipelineQualityDiagnostics -Results @($execution.results) -PlanSteps @($execution.plan.steps) |
            Where-Object { $_.capability -eq $Capability })
        $exitCode = [int]$execution.exitCode
        if (-not $execution.approved -or $performedResults.Count -eq 0) {
            $exitCode = 1
            $diagnostics = @($diagnostics) + @([pscustomobject]@{
                schemaVersion = "1.0"
                capability = $Capability
                ruleId = if (-not $execution.approved) { "EXECUTION_NOT_APPROVED" } else { "CAPABILITY_NOT_EXECUTED" }
                severity = "error"
                message = if (-not $execution.approved) { "Capability execution was not approved." } else { "No allowlisted step for this capability was executed." }
                tool = "universal-cicd"
            })
        }
        $payload = [ordered]@{
            schemaVersion = "1.0"
            capability = $Capability
            exitCode = $exitCode
            diagnostics = @($diagnostics)
        }
        [Console]::Out.WriteLine(($payload | ConvertTo-Json -Depth 12 -Compress))
        if ($exitCode -ne 0) { exit $exitCode }
        return
    }
    Write-Host ("Universal CI/CD — capability: {0}" -f $Capability)
    if (-not $execution.approved) {
        Write-CicdLog -Level WARN -Message "Plano somente leitura: nenhuma ferramenta foi executada. Revise e use -Approve para executar."
        foreach ($step in $execution.plan.steps | Where-Object { $_.capability -eq $Capability }) {
            Write-Host ("  [{0}] {1} — {2}" -f $step.status, $step.name, $step.reason)
        }
        Write-Host "Execução realizada: não"
        return
    }
    foreach ($result in $execution.results) {
        Write-Host ("  [{0}] {1} — {2}" -f $result.status, $result.name, $result.summary)
    }
    if ($execution.reportPath) { Write-Host ("Relatório: {0}" -f $execution.reportPath) }
    Write-Host "Execução realizada: sim"
    if ($execution.exitCode -ne 0) { exit $execution.exitCode }
}

function Show-WorkspaceProjects {
    $config = Get-CicdConfig -Path $script:ConfigPath
    $projects = @(Get-CicdWorkspaceProjects -Root $script:ProjectRoot -ExcludeDirectories @($config.detection.excludeDirectories))
    if ($projects.Count -eq 0) { Write-CicdLog -Level WARN -Message "Nenhum projeto encontrado."; return }
    Write-Host "Projetos encontrados: $($projects.Count)"
    foreach ($project in $projects) { Write-Host ("  - {0} ({1}) [{2}]" -f $project.relativePath, $project.name, ($project.markers -join ", ")) }
}
function Invoke-WorkspaceRun {
    $config = Get-CicdConfig -Path $script:ConfigPath
    $execution = Invoke-CicdWorkspacePipeline -Root $script:ProjectRoot -Config $config -Approve:$Approve -TimeoutSeconds $TimeoutSeconds
    foreach ($project in $execution.projects) {
        $state = if ($project.exitCode -eq 0) { "OK" } else { "FAIL" }
        Write-Host ("[{0}] {1} — {2} tecnologia(s)" -f $state, $project.project, $project.technologies.Count)
        foreach ($result in $project.results) { Write-Host ("    [{0}] {1}" -f $result.status, $result.name) }
        if ($project.reportPath) { Write-Host "    Relatório: $($project.reportPath)" }
    }
    Write-Host "Projetos processados: $($execution.projectCount)"
    if ($execution.exitCode -ne 0) { exit $execution.exitCode }
}
function Show-RunHistory {
    $reports = @(Get-CicdRunHistory -ProjectRoot $script:ProjectRoot)
    if ($reports.Count -eq 0) { Write-Host "Nenhuma execução registrada."; return }
    $reports | Format-Table generatedAt, project, exitCode, resultCount, path -AutoSize
}
function Export-LatestReport {
    $path = Export-CicdReport -ProjectRoot $script:ProjectRoot -ReportPath $ReportPath -Format $ReportFormat
    Write-CicdLog -Level INFO -Message "Relatório exportado: $path"
}
function Inspect-Ups {
    $path = if ([System.IO.Path]::IsPathRooted($UpsPath)) { $UpsPath } else { Join-Path $script:ProjectRoot $UpsPath }
    $inspection = Get-CicdUpsInspection -Path $path -ProjectRoot $script:ProjectRoot
    Write-Host "Universal CI/CD — inspeção UPS"
    Write-Host "Arquivo: $($inspection.sourcePath)"
    Write-Host "Projeto: $($inspection.projectName)"
    Write-Host "Schema: $($inspection.schemaVersion)"
    Write-Host "Etapas: $($inspection.stepCount) (ativas: $($inspection.enabledStepCount))"
    foreach ($step in $inspection.steps) {
        $state = if ($step.enabled) { "ENABLED" } else { "DISABLED" }
        $dependencies = if ($step.dependsOn.Count -gt 0) { $step.dependsOn -join ", " } else { "nenhuma" }
        Write-Host ("  [{0}] {1} — adapter={2}; depende de={3}; diretório={4}" -f $state, $step.name, $step.adapter, $dependencies, $step.workingDirectory)
    }
    Write-Host "Modo: somente leitura"
    Write-Host "Execução realizada: não"
    Write-Host "Arquivos alterados: não"
}
function Invoke-StructureInspection {
    $rulesPath = $StructureRulesPath
    $audit = Get-CicdStructureAudit -ProjectRoot $script:ProjectRoot -RulesPath $rulesPath
    Write-Host "Universal CI/CD — auditoria estrutural"
    Write-Host "Arquivos: $($audit.fileCount); diretórios: $($audit.directoryCount); entradas verificadas: $($audit.scannedEntries)"
    if (-not $audit.rulesConfigured) {
        Write-Host "Regras: não configuradas (crie $rulesPath para aplicar regras do projeto)."
    } else {
        Write-Host "Regras: $($audit.rulesPath)"
    }
    $diagnosticsPath = if ([System.IO.Path]::IsPathRooted($QualityDiagnosticsPath)) { $QualityDiagnosticsPath } else { Join-Path $script:ProjectRoot $QualityDiagnosticsPath }
    $diagnosticsDirectory = Split-Path -Parent $diagnosticsPath
    if ($diagnosticsDirectory -and -not (Test-Path -LiteralPath $diagnosticsDirectory -PathType Container)) { New-Item -ItemType Directory -Path $diagnosticsDirectory -Force | Out-Null }
    @($audit.diagnostics) | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $diagnosticsPath -Encoding utf8
    Write-Host "Diagnósticos normalizados: $diagnosticsPath"
    foreach ($finding in $audit.findings) {
        Write-Host ("  [{0}] {1} — {2}: {3}" -f $finding.severity.ToUpperInvariant(), $finding.ruleId, $finding.path, $finding.message)
    }
    Write-Host "Erros: $($audit.errorCount); avisos: $($audit.warningCount)"
    Write-Host "Modo: somente leitura; execução de código: não"
    if ($audit.errorCount -gt 0) { exit 1 }
}
function Invoke-QualityGate {
    $diagnosticsPath = if ([System.IO.Path]::IsPathRooted($QualityDiagnosticsPath)) { $QualityDiagnosticsPath } else { Join-Path $script:ProjectRoot $QualityDiagnosticsPath }
    $policyPath = if ([System.IO.Path]::IsPathRooted($QualityGatePolicyPath)) { $QualityGatePolicyPath } else { Join-Path $script:ProjectRoot $QualityGatePolicyPath }
    $outputPath = if ([System.IO.Path]::IsPathRooted($QualityGateReportPath)) { $QualityGateReportPath } else { Join-Path $script:ProjectRoot $QualityGateReportPath }
    $gate = Invoke-CicdQualityGate -DiagnosticsPath $diagnosticsPath -PolicyPath $policyPath -OutputPath $outputPath
    $state = if ($gate.passed) { "PASSED" } else { "BLOCKED" }
    Write-Host "Universal CI/CD — Quality Gate"
    Write-Host ("Resultado: {0}" -f $state)
    Write-Host ("Diagnósticos: {0}; erros: {1}; avisos: {2}; info: {3}; hints: {4}" -f $gate.diagnosticsCount,$gate.counts.error,$gate.counts.warning,$gate.counts.info,$gate.counts.hint)
    Write-Host ("Supressões válidas: {0}; diagnósticos inválidos: {1}" -f $gate.suppressedCount,$gate.invalidDiagnosticIndexes.Count)
    foreach ($finding in $gate.blockingFindings) { Write-Host ("  [BLOCK] {0} ({1}) — {2}" -f $finding.ruleId,$finding.severity,$finding.message) }
    if ($gate.invalidDiagnosticIndexes.Count -gt 0) { Write-Host ("  [INVALID] Índices: {0}" -f ($gate.invalidDiagnosticIndexes -join ", ")) }
    Write-Host "Relatório: $outputPath"
    Write-Host "Modo: avaliação somente; nenhuma ferramenta ou código do projeto foi executado."
    if (-not $gate.passed) { exit 1 }
}
function Show-Status {
    Write-Host "Universal CI/CD - status local"
    Write-Host "Raiz: $script:ProjectRoot"
    Write-Host "Versão: $script:Version"
    if (Test-Path -LiteralPath $script:ConfigPath) {
        Write-Host "Configuração: encontrada ($script:ConfigPath)"
    } else {
        Write-CicdLog -Level WARN -Message "Configuração não encontrada. Execute: pwsh ./cicd.ps1 init"
    }
    $reportsPath = Join-Path $script:CicdRoot "reports"
    if (Test-Path -LiteralPath $reportsPath) {
        $reports = @(Get-ChildItem -LiteralPath $reportsPath -File -ErrorAction SilentlyContinue)
        Write-Host "Relatórios locais: $($reports.Count)"
    } else { Write-Host "Relatórios locais: 0" }
    $planPath = Join-Path $script:CicdRoot "plans/latest-plan.json"
    if (Test-Path -LiteralPath $planPath) { Write-Host "Plano: encontrado ($planPath)" } else { Write-Host "Plano: não gerado" }
    Write-Host "Execução: disponível com aprovação explícita (-Approve)."
}
try {
    switch ($Command) {
        "version" { Write-Host "Universal CI/CD $script:Version" }
        "init" { Initialize-Project }
        "detect" { Invoke-Detection }
        "validate-config" { Invoke-ConfigValidation }
        "plan" { Invoke-Plan }
        "run" { Invoke-Run }
        "lint" { Invoke-Lint }
        "execute-capability" { Invoke-Capability }
        "inspect-structure" { Invoke-StructureInspection }
        "quality-gate" { Invoke-QualityGate }
        "discover-projects" { Show-WorkspaceProjects }
        "run-workspaces" { Invoke-WorkspaceRun }
        "history" { Show-RunHistory }
        "export-report" { Export-LatestReport }
        "inspect-ups" { Inspect-Ups }
        "status" { Show-Status }
        default { Show-Help }
    }
} catch {
    Write-CicdLog -Level ERROR -Message "Falha ao executar '$Command': $($_.Exception.Message)"
    exit 1
}