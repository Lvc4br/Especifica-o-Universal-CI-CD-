if (-not (Get-Command ConvertFrom-CicdRuffDiagnostics -ErrorAction SilentlyContinue) -or -not (Get-Command ConvertFrom-CicdStylelintDiagnostics -ErrorAction SilentlyContinue)) {
    . (Join-Path $PSScriptRoot "QualityDiagnostics.ps1")
}

function Get-CicdAdapter {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$StepId,[Parameter(Mandatory)][string]$ProjectRoot)
    return Get-CicdAdapterDefinition -StepId $StepId -ProjectRoot $ProjectRoot
}

function New-CicdSourceArtifact {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$ProjectRoot)

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $root = [System.IO.Path]::GetFullPath($ProjectRoot)
    $cicdDirectory = Join-Path $root ".cicd"
    if (Test-Path -LiteralPath $cicdDirectory) {
        $cicdItem = Get-Item -LiteralPath $cicdDirectory -Force
        if (($cicdItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "O diretório .cicd não pode ser symlink/junction para criar artefatos."
        }
    } else {
        New-Item -ItemType Directory -Path $cicdDirectory -Force | Out-Null
    }

    $artifactDirectory = Join-Path $cicdDirectory "artifacts"
    if (Test-Path -LiteralPath $artifactDirectory) {
        $artifactItem = Get-Item -LiteralPath $artifactDirectory -Force
        if (($artifactItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "O diretório .cicd/artifacts não pode ser symlink/junction."
        }
        if (-not $artifactItem.PSIsContainer) { throw "O caminho .cicd/artifacts precisa ser um diretório." }
    } else {
        New-Item -ItemType Directory -Path $artifactDirectory | Out-Null
    }

    $stamp = Get-Date -Format "yyyyMMdd-HHmmss-fff"
    $artifactPath = Join-Path $artifactDirectory "$stamp-source.zip"
    $excluded = @(
        ".git", ".cicd", ".ssh", ".aws", ".azure", "secrets",
        "node_modules", ".venv", "venv", "bin", "obj", "dist", "build",
        "target", "vendor", "__pycache__", ".pytest_cache", ".mypy_cache",
        ".ruff_cache", ".gradle", ".dart_tool", "coverage"
    )

    $files = @(Get-ChildItem -LiteralPath $root -File -Recurse -Force -ErrorAction Stop | Where-Object {
        $relative = [System.IO.Path]::GetRelativePath($root, $_.FullName)
        $segments = $relative -split '[/\\]'
        $name = $_.Name
        $sensitiveFile = (
            $name -match '^(?i)(\.env($|\.)|id_rsa$|id_ed25519$|credentials($|\.)|secrets($|\.))' -or
            $name -match '(?i)\.(pem|key|pfx|p12|jks|keystore)$'
        )
        $isExcluded = @($segments | Where-Object { $_ -in $excluded }).Count -gt 0
        $isLink = ($_.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0
        -not $isExcluded -and -not $sensitiveFile -and -not $isLink
    })

    if ($files.Count -eq 0) { throw "Nenhum arquivo elegível encontrado para empacotar." }

    $archive = [System.IO.Compression.ZipFile]::Open($artifactPath, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($file in $files) {
            $relative = [System.IO.Path]::GetRelativePath($root, $file.FullName).Replace('\', '/')
            [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $archive, $file.FullName, $relative, [System.IO.Compression.CompressionLevel]::Optimal
            )
        }
    } finally {
        $archive.Dispose()
    }
    return $artifactPath
}

function Get-CicdPipelineQualityDiagnostics {
    [CmdletBinding()]
    param(
        [object[]]$Results = @(),
        [object[]]$PlanSteps = @()
    )

    $stepsById = @{}
    foreach ($step in @($PlanSteps)) {
        if ($null -ne $step -and -not [string]::IsNullOrWhiteSpace([string]$step.id)) {
            $stepsById[[string]$step.id] = $step
        }
    }

    $diagnostics = [System.Collections.Generic.List[object]]::new()
    foreach ($result in @($Results)) {
        if ($null -eq $result) { continue }

        $nativeDiagnosticsValue = $null
        if ($result -is [System.Collections.IDictionary]) {
            if ($result.Contains("diagnostics")) { $nativeDiagnosticsValue = $result["diagnostics"] }
        } else {
            $nativeDiagnosticsProperty = $result.PSObject.Properties["diagnostics"]
            if ($null -ne $nativeDiagnosticsProperty) { $nativeDiagnosticsValue = $nativeDiagnosticsProperty.Value }
        }
        foreach ($nativeDiagnostic in @($nativeDiagnosticsValue)) {
            if ($null -ne $nativeDiagnostic) { $diagnostics.Add($nativeDiagnostic) }
        }
        if ($result.status -notin @("FAILED", "BLOCKED", "NOT_IMPLEMENTED")) { continue }

        $step = if ($stepsById.ContainsKey([string]$result.id)) { $stepsById[[string]$result.id] } else { $null }
        $stepCapability = ""
        if ($null -ne $step) {
            if ($step -is [System.Collections.IDictionary] -and $step.Contains("capability")) {
                $stepCapability = [string]$step["capability"]
            } else {
                $stepCapabilityProperty = $step.PSObject.Properties["capability"]
                if ($null -ne $stepCapabilityProperty) { $stepCapability = [string]$stepCapabilityProperty.Value }
            }
        }
        if (-not [string]::IsNullOrWhiteSpace($stepCapability)) {
            $capability = $stepCapability
        } else {
            $stepCategory = if ($null -eq $step) { "" } else { [string]$step.category }
            $capability = switch ($stepCategory) {
                "test" { "test" }
                "build" { "build" }
                "security" { "security" }
                "delivery" { "delivery" }
                default { "code-analysis" }
            }
        }
        $ruleId = switch ([string]$result.status) {
            "FAILED" { "PIPELINE_STEP_FAILED" }
            "BLOCKED" { "PIPELINE_STEP_BLOCKED" }
            "NOT_IMPLEMENTED" { "PIPELINE_STEP_NOT_IMPLEMENTED" }
        }
        $message = [string]$result.summary
        if ([string]::IsNullOrWhiteSpace($message)) { $message = "A etapa '$($result.id)' não foi concluída." }
        if ($message.Length -gt 2000) { $message = $message.Substring(0, 2000) }

        $diagnostic = [ordered]@{
            schemaVersion = "1.0"
            capability = $capability
            ruleId = $ruleId
            severity = "error"
            message = $message
            tool = if ([string]::IsNullOrWhiteSpace([string]$result.tool)) { "universal-cicd" } else { [string]$result.tool }
        }
        $diagnostics.Add([pscustomobject]$diagnostic)
    }

    return @($diagnostics.ToArray())
}

function Invoke-CicdPipelineQualityGate {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$RunId,
        [object[]]$PipelineResults = @(),
        [object[]]$PlanSteps = @()
    )

    $parsedRunId = [guid]::Empty
    if (-not [guid]::TryParse($RunId, [ref]$parsedRunId)) {
        throw "Identificador de execução inválido."
    }

    $cicdDirectory = Join-Path $ProjectRoot ".cicd"
    if (Test-Path -LiteralPath $cicdDirectory) {
        $cicdItem = Get-Item -LiteralPath $cicdDirectory -Force
        if (($cicdItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "O diretório .cicd não pode ser symlink/junction para armazenar resultados de qualidade."
        }
    } else {
        New-Item -ItemType Directory -Path $cicdDirectory -Force | Out-Null
    }

    $rulesRelativePath = ".cicd/structure.rules.json"
    $rulesPath = Join-Path $ProjectRoot $rulesRelativePath
    $rulesConfigured = Test-Path -LiteralPath $rulesPath -PathType Leaf
    $diagnostics = [System.Collections.Generic.List[object]]::new()

    if ($rulesConfigured) {
        $audit = Get-CicdStructureAudit -ProjectRoot $ProjectRoot -RulesPath $rulesRelativePath
        foreach ($diagnostic in @($audit.diagnostics)) { $diagnostics.Add($diagnostic) }
    }

    $pipelineDiagnostics = @(Get-CicdPipelineQualityDiagnostics -Results $PipelineResults -PlanSteps $PlanSteps)
    foreach ($diagnostic in $pipelineDiagnostics) { $diagnostics.Add($diagnostic) }

    if (-not $rulesConfigured -and $diagnostics.Count -eq 0) {
        return [pscustomobject]@{ applicable=$false; passed=$false; diagnosticsPath=$null; reportPath=$null; diagnosticsCount=0 }
    }

    $runsDirectory = Join-Path $cicdDirectory "runs"
    if (Test-Path -LiteralPath $runsDirectory) {
        $runsItem = Get-Item -LiteralPath $runsDirectory -Force
        if (($runsItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "O diretório .cicd/runs não pode ser symlink/junction."
        }
    } else {
        New-Item -ItemType Directory -Path $runsDirectory -Force | Out-Null
    }

    $runDirectory = Join-Path $runsDirectory $RunId
    if (Test-Path -LiteralPath $runDirectory) {
        throw "O diretório desta execução já existe; reutilização de RunId não permitida."
    }
    New-Item -ItemType Directory -Path $runDirectory | Out-Null

    $qualityDirectory = Join-Path $runDirectory "quality"
    New-Item -ItemType Directory -Path $qualityDirectory | Out-Null
    $diagnosticsPath = Join-Path $qualityDirectory "diagnostics.json"
    $reportPath = Join-Path $qualityDirectory "quality-gate-result.json"
    $policyPath = Join-Path $cicdDirectory "quality-gate-policy.json"
    if (Test-Path -LiteralPath $policyPath -PathType Leaf) {
        $policyItem = Get-Item -LiteralPath $policyPath -Force
        if (($policyItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "A política do Quality Gate não pode ser symlink/junction."
        }
    }

    # Only diagnostics generated by this run are evaluated; legacy shared files are ignored.
    ConvertTo-Json -InputObject @($diagnostics.ToArray()) -Depth 12 |
        Set-Content -LiteralPath $diagnosticsPath -Encoding utf8
    $gate = Invoke-CicdQualityGate -DiagnosticsPath $diagnosticsPath -PolicyPath $policyPath -OutputPath $reportPath

    [pscustomobject]@{
        applicable=$true
        passed=[bool]$gate.passed
        diagnosticsPath=$diagnosticsPath
        reportPath=$reportPath
        diagnosticsCount=$gate.diagnosticsCount
        blockingCount=@($gate.blockingFindings).Count
        invalidCount=@($gate.invalidDiagnosticIndexes).Count
    }
}

function Invoke-CicdPipeline {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][object]$Config,
        [switch]$Approve,
        [bool]$EnableQualityGate = $true,
        [ValidateSet("lint","code-analysis","build","test","security","delivery")][string[]]$CapabilityFilter = @(),
        [ValidateRange(1,86400)][int]$TimeoutSeconds = 600
    )

    $plan = Get-CicdExecutionPlan -ProjectRoot $ProjectRoot -Config $Config
    if (@($CapabilityFilter).Count -gt 0) {
        foreach ($step in $plan.steps) {
            if ($step.capability -notin $CapabilityFilter -and $step.status -in @("PLANNED", "BLOCKED", "NOT_IMPLEMENTED")) {
                $step.status = "SKIPPED"
                $step.reason = "Etapa fora das capacidades selecionadas: $($CapabilityFilter -join ', ')."
            }
        }
    }
    $results = [System.Collections.Generic.List[object]]::new()
    $runId = [guid]::NewGuid().ToString("N")
    $qualityGateHandled = $false
    $qualityGateEvaluated = $false
    $qualityGateBlocked = $false
    $qualityGateStatus = "SKIPPED"
    $qualityGateDiagnosticsPath = $null
    $qualityGateReportPath = $null
    $qualityGateSummary = $null
    $planned = @($plan.steps | Where-Object {
        $_.status -eq "PLANNED" -and $_.category -in @("check","test","build","security","delivery")
    })

    if (-not $Approve) {
        foreach ($step in $planned) {
            $results.Add((New-CicdResult -Id $step.id -Name $step.name -Status "SKIPPED" -Summary "Aguardando aprovação explícita."))
        }
        return [pscustomobject]@{
            approved = $false
            performed = $false
            plan = $plan
            results = @($results)
            exitCode = 0
            reportPath = $null
        }
    }

    foreach ($step in $plan.steps) {
        if ($step.category -eq "delivery" -and -not $qualityGateHandled) {
            $qualityGateHandled = $true
            if (-not $EnableQualityGate) {
                $qualityGateSummary = "Quality Gate não faz parte deste fluxo focado."
                $results.Add((New-CicdResult -Id "quality-gate" -Name "Quality Gate" -Status "SKIPPED" -Summary $qualityGateSummary -Tool "internal"))
            } else {
                try {
                    $gateExecution = Invoke-CicdPipelineQualityGate -ProjectRoot $ProjectRoot -RunId $runId -PipelineResults @($results) -PlanSteps @($plan.steps)
                    $qualityGateDiagnosticsPath = $gateExecution.diagnosticsPath
                    $qualityGateReportPath = $gateExecution.reportPath
                    if (-not $gateExecution.applicable) {
                        $qualityGateSummary = "Nenhum produtor de diagnósticos configurado; gate não aplicável (não considerado aprovado)."
                        $results.Add((New-CicdResult -Id "quality-gate" -Name "Quality Gate" -Status "SKIPPED" -Summary $qualityGateSummary -Tool "internal"))
                    } elseif ($gateExecution.passed) {
                        $qualityGateEvaluated = $true
                        $qualityGateStatus = "PASSED"
                        $qualityGateSummary = "Política aprovada; $($gateExecution.diagnosticsCount) diagnóstico(s). Relatório: $($gateExecution.reportPath)"
                        $results.Add((New-CicdResult -Id "quality-gate" -Name "Quality Gate" -Status "PASSED" -Summary $qualityGateSummary -Tool "internal"))
                    } else {
                        $qualityGateEvaluated = $true
                        $qualityGateBlocked = $true
                        $qualityGateStatus = "BLOCKED"
                        $qualityGateSummary = "Política bloqueou a execução. Bloqueios: $($gateExecution.blockingCount); diagnósticos inválidos: $($gateExecution.invalidCount). Relatório: $($gateExecution.reportPath)"
                        $results.Add((New-CicdResult -Id "quality-gate" -Name "Quality Gate" -Status "BLOCKED" -Summary $qualityGateSummary -Tool "internal"))
                    }
                } catch {
                    $qualityGateEvaluated = $true
                    $qualityGateBlocked = $true
                    $qualityGateStatus = "BLOCKED"
                    $qualityGateSummary = "Quality Gate falhou de forma segura: $($_.Exception.Message)"
                    $results.Add((New-CicdResult -Id "quality-gate" -Name "Quality Gate" -Status "BLOCKED" -Summary $qualityGateSummary -Tool "internal"))
                }
            }
        }

        if ($step.category -eq "delivery" -and $qualityGateBlocked -and $step.status -eq "PLANNED") {
            $results.Add((New-CicdResult -Id $step.id -Name $step.name -Status "BLOCKED" -Summary "Delivery impedido pelo Quality Gate." -Tool "internal"))
            continue
        }
        if ($step.status -ne "PLANNED" -or $step.category -notin @("check","test","build","security","delivery")) {
            $status = switch ($step.status) {
                "BLOCKED" { "BLOCKED" }
                "DISABLED" { "SKIPPED" }
                "NOT_APPLICABLE" { "SKIPPED" }
                "NOT_IMPLEMENTED" { "NOT_IMPLEMENTED" }
                default { "SKIPPED" }
            }
            $results.Add((New-CicdResult -Id $step.id -Name $step.name -Status $status -Summary $step.reason))
            continue
        }

        if ($step.id -eq "delivery-source-archive") {
            try {
                $artifact = New-CicdSourceArtifact -ProjectRoot $ProjectRoot
                $deliveryResult = New-CicdResult -Id $step.id -Name $step.name -Status "PASSED" -Summary "Pacote de código-fonte criado." -Tool "internal" -Command "Create source archive"
                $deliveryResult.artifacts = @($artifact)
                $results.Add($deliveryResult)
            } catch {
                $results.Add((New-CicdResult -Id $step.id -Name $step.name -Status "FAILED" -Summary "Falha ao criar artefato: $($_.Exception.Message)" -Tool "internal"))
            }
            continue
        }

        $adapter = Get-CicdAdapter -StepId $step.id -ProjectRoot $ProjectRoot
        if ($null -eq $adapter) {
            $results.Add((New-CicdResult -Id $step.id -Name $step.name -Status "NOT_IMPLEMENTED" -Summary "Adaptador não registrado na allowlist."))
            continue
        }

        $dependencyCheck = Test-CicdAdapterDependencies -ProjectRoot $ProjectRoot -Ecosystem $adapter.ecosystem -StepId $step.id
        if (-not $dependencyCheck.available) {
            $results.Add((New-CicdResult -Id $step.id -Name $step.name -Status "BLOCKED" -Summary ([string]$dependencyCheck.reason) -Tool $adapter.tool))
            continue
        }

        $command = Get-Command -Name $adapter.tool -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -eq $command) {
            $results.Add((New-CicdResult -Id $step.id -Name $step.name -Status "BLOCKED" -Summary "Executável '$($adapter.tool)' não encontrado."))
            continue
        }

        $processArguments = @($adapter.arguments)
        if ($adapter.diagnosticsFormat -eq "ruff-json" -and $processArguments.Count -gt 0) {
            $processArguments = @($processArguments[0], "--output-format", "json") + @($processArguments | Select-Object -Skip 1)
        } elseif ($adapter.diagnosticsFormat -eq "rubocop-json") {
            $processArguments += @("--format", "json")
        } elseif ($adapter.diagnosticsFormat -eq "stylelint-json") {
            $processArguments += @("--formatter", "json")
        }
        $processResult = Invoke-CicdProcess -Executable $command.Source -Arguments $processArguments -WorkingDirectory $ProjectRoot -TimeoutSeconds $TimeoutSeconds
        $nativeDiagnostics = @()
        $diagnosticOutputInvalid = $false
        if ($adapter.diagnosticsFormat -eq "ruff-json" -and $adapter.capability -eq "lint") {
            $parsedNative = ConvertFrom-CicdRuffDiagnostics -Json $processResult.stdout -ProjectRoot $ProjectRoot
            $nativeDiagnostics = @($parsedNative.diagnostics)
            $diagnosticOutputInvalid = -not $parsedNative.valid
        } elseif ($adapter.diagnosticsFormat -eq "rubocop-json" -and $adapter.capability -eq "lint") {
            $parsedNative = ConvertFrom-CicdRubocopDiagnostics -Json $processResult.stdout -ProjectRoot $ProjectRoot
            $nativeDiagnostics = @($parsedNative.diagnostics)
            $diagnosticOutputInvalid = -not $parsedNative.valid
        } elseif ($adapter.diagnosticsFormat -eq "stylelint-json" -and $adapter.capability -eq "lint") {
            $parsedNative = ConvertFrom-CicdStylelintDiagnostics -Json $processResult.stdout -ProjectRoot $ProjectRoot
            $nativeDiagnostics = @($parsedNative.diagnostics)
            $diagnosticOutputInvalid = -not $parsedNative.valid
        }
        $diagnosticOutputInvalid = $diagnosticOutputInvalid -or (@($nativeDiagnostics | Where-Object { $_.severity -eq "error" }).Count -gt 0)
        $status = if ($processResult.timedOut -or $processResult.outputLimitExceeded -or $processResult.exitCode -ne 0 -or $diagnosticOutputInvalid) { "FAILED" } else { "PASSED" }
        $summary = if ($processResult.processTerminationTimedOut) {
            "O processo não confirmou encerramento dentro da janela adicional de 5 segundos após a solicitação de término."
        } elseif ($processResult.streamDrainTimedOut) {
            "A drenagem de stdout/stderr excedeu a janela de 2 segundos; os leitores foram fechados para limitar a espera."
        } elseif ($processResult.timedOut) {
            "Tempo limite de execução excedido após $TimeoutSeconds segundo(s)."
        } elseif ($processResult.outputLimitExceeded) {
            "Processo encerrado porque excedeu o limite combinado de $($processResult.outputLimitCharacters) caracteres de saída."
        } elseif ($diagnosticOutputInvalid) {
            "A saída estruturada do adaptador de lint é inválida ou contém caminhos inseguros."
        } elseif ($status -eq "PASSED") {
            "Processo concluído com código 0."
        } else {
            "Processo terminou com código $($processResult.exitCode)."
        }

        $result = New-CicdResult -Id $step.id -Name $step.name -Status $status -Summary $summary -Tool $adapter.tool -ExitCode $processResult.exitCode -Command ($adapter.tool + " " + ($processArguments -join " "))
        $result.startedAt = $processResult.startedAt
        $result.finishedAt = $processResult.finishedAt
        $result.durationMs = $processResult.durationMs
        $result | Add-Member -NotePropertyName outputLimitExceeded -NotePropertyValue ([bool]$processResult.outputLimitExceeded)
        $result | Add-Member -NotePropertyName outputLimitCharacters -NotePropertyValue ([int]$processResult.outputLimitCharacters)
        $result | Add-Member -NotePropertyName processTerminationTimedOut -NotePropertyValue ([bool]$processResult.processTerminationTimedOut)
        $result | Add-Member -NotePropertyName streamDrainTimedOut -NotePropertyValue ([bool]$processResult.streamDrainTimedOut)
        if ($nativeDiagnostics.Count -gt 0) { $result | Add-Member -NotePropertyName diagnostics -NotePropertyValue $nativeDiagnostics }
        $result | Add-Member -NotePropertyName stdout -NotePropertyValue (Protect-CicdOutput -Text $processResult.stdout)
        $result | Add-Member -NotePropertyName stderr -NotePropertyValue (Protect-CicdOutput -Text $processResult.stderr)
        $results.Add($result)
    }

    # Preserve the planned capability on every result so historical run reports can
    # distinguish an executed check from a skipped, blocked or unavailable one.
    $capabilitiesByStepId = @{}
    foreach ($plannedStep in @($plan.steps)) {
        if ($null -ne $plannedStep -and -not [string]::IsNullOrWhiteSpace([string]$plannedStep.id)) {
            $capabilitiesByStepId[[string]$plannedStep.id] = [string]$plannedStep.capability
        }
    }
    foreach ($pipelineResult in @($results)) {
        $resultId = [string]$pipelineResult.id
        $resultCapability = if ($resultId -eq "quality-gate") {
            "quality-gate"
        } elseif ($capabilitiesByStepId.ContainsKey($resultId) -and -not [string]::IsNullOrWhiteSpace($capabilitiesByStepId[$resultId])) {
            $capabilitiesByStepId[$resultId]
        } else {
            "unknown"
        }
        $pipelineResult | Add-Member -NotePropertyName capability -NotePropertyValue $resultCapability -Force
    }

    $exitCode = Get-CicdExitCode -Results @($results)
    $cicdDirectory = Join-Path $ProjectRoot ".cicd"
    if (Test-Path -LiteralPath $cicdDirectory) {
        $cicdItem = Get-Item -LiteralPath $cicdDirectory -Force
        if (($cicdItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "O diretório .cicd não pode ser symlink/junction para gravar relatórios."
        }
    } else {
        New-Item -ItemType Directory -Path $cicdDirectory -Force | Out-Null
    }
    $reportDirectory = Join-Path $cicdDirectory "reports"
    if (Test-Path -LiteralPath $reportDirectory) {
        $reportDirectoryItem = Get-Item -LiteralPath $reportDirectory -Force
        if (($reportDirectoryItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "O diretório .cicd/reports não pode ser symlink/junction."
        }
        if (-not $reportDirectoryItem.PSIsContainer) { throw "O caminho .cicd/reports precisa ser um diretório." }
    } else {
        New-Item -ItemType Directory -Path $reportDirectory | Out-Null
    }
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss-fff"
    $reportPath = Join-Path $reportDirectory "$stamp-$runId-run.json"
    $report = [pscustomobject]@{
        schemaVersion = "1.0"
        toolVersion = "0.5.0-dev"
        project = $plan.project
        projectRoot = $plan.projectRoot
        generatedAt = (Get-Date).ToString("o")
        runId = $runId
        qualityGate = [pscustomobject]@{ evaluated=$qualityGateEvaluated; status=$qualityGateStatus; blocked=$qualityGateBlocked; diagnosticsPath=$qualityGateDiagnosticsPath; reportPath=$qualityGateReportPath; summary=$qualityGateSummary }
        approved = $true
        performed = $true
        exitCode = $exitCode
        technologies = $plan.technologies
        results = @($results)
    }
    $report | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $reportPath -Encoding utf8

    return [pscustomobject]@{
        approved = $true
        performed = $true
        plan = $plan
        results = @($results)
        exitCode = $exitCode
        reportPath = $reportPath
    }
}
