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
    $artifactDirectory = Join-Path $root ".cicd/artifacts"
    if (-not (Test-Path -LiteralPath $artifactDirectory -PathType Container)) {
        New-Item -ItemType Directory -Path $artifactDirectory -Force | Out-Null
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

function Invoke-CicdPipelineQualityGate {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$RunId
    )

    $rulesRelativePath = ".cicd/structure.rules.json"
    $rulesPath = Join-Path $ProjectRoot $rulesRelativePath
    if (-not (Test-Path -LiteralPath $rulesPath -PathType Leaf)) {
        return [pscustomobject]@{ applicable=$false; passed=$false; diagnosticsPath=$null; reportPath=$null; diagnosticsCount=0 }
    }

    if ($RunId -notmatch '^[a-f0-9]{32}    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][object]$Config,
        [switch]$Approve,
        [bool]$EnableQualityGate = $true,
        [ValidateRange(1,86400)][int]$TimeoutSeconds = 600
    )

    $plan = Get-CicdExecutionPlan -ProjectRoot $ProjectRoot -Config $Config
    $results = [System.Collections.Generic.List[object]]::new()
    $runId = [guid]::NewGuid().ToString("N")
    $qualityGateEvaluated = $false
    $qualityGateBlocked = $false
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
        if ($step.category -eq "delivery" -and -not $qualityGateEvaluated) {
            $qualityGateEvaluated = $true
            if (-not $EnableQualityGate) {
                $qualityGateSummary = "Quality Gate não faz parte deste fluxo focado."
                $results.Add((New-CicdResult -Id "quality-gate" -Name "Quality Gate" -Status "SKIPPED" -Summary $qualityGateSummary -Tool "internal"))
            } else {
                try {
                    $gateExecution = Invoke-CicdPipelineQualityGate -ProjectRoot $ProjectRoot -RunId $runId
                    if (-not $gateExecution.applicable) {
                        $qualityGateSummary = "Nenhum produtor de diagnósticos configurado; gate não aplicável (não considerado aprovado)."
                        $results.Add((New-CicdResult -Id "quality-gate" -Name "Quality Gate" -Status "SKIPPED" -Summary $qualityGateSummary -Tool "internal"))
                    } elseif ($gateExecution.passed) {
                        $qualityGateSummary = "Política aprovada; $($gateExecution.diagnosticsCount) diagnóstico(s). Relatório: $($gateExecution.reportPath)"
                        $results.Add((New-CicdResult -Id "quality-gate" -Name "Quality Gate" -Status "PASSED" -Summary $qualityGateSummary -Tool "internal"))
                    } else {
                        $qualityGateBlocked = $true
                        $qualityGateSummary = "Política bloqueou a execução. Bloqueios: $($gateExecution.blockingCount); diagnósticos inválidos: $($gateExecution.invalidCount). Relatório: $($gateExecution.reportPath)"
                        $results.Add((New-CicdResult -Id "quality-gate" -Name "Quality Gate" -Status "BLOCKED" -Summary $qualityGateSummary -Tool "internal"))
                    }
                } catch {
                    $qualityGateBlocked = $true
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
                $deliveryResult | Add-Member -NotePropertyName artifacts -NotePropertyValue @($artifact)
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

        $command = Get-Command -Name $adapter.tool -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -eq $command) {
            $results.Add((New-CicdResult -Id $step.id -Name $step.name -Status "BLOCKED" -Summary "Executável '$($adapter.tool)' não encontrado."))
            continue
        }

        $processResult = Invoke-CicdProcess -Executable $command.Source -Arguments $adapter.arguments -WorkingDirectory $ProjectRoot -TimeoutSeconds $TimeoutSeconds
        $status = if ($processResult.timedOut -or $processResult.exitCode -ne 0) { "FAILED" } else { "PASSED" }
        $summary = if ($processResult.timedOut) {
            "Tempo limite excedido após $TimeoutSeconds segundo(s)."
        } elseif ($status -eq "PASSED") {
            "Processo concluído com código 0."
        } else {
            "Processo terminou com código $($processResult.exitCode)."
        }

        $result = New-CicdResult -Id $step.id -Name $step.name -Status $status -Summary $summary -Tool $adapter.tool -ExitCode $processResult.exitCode -Command ($adapter.tool + " " + ($adapter.arguments -join " "))
        $result.startedAt = $processResult.startedAt
        $result.finishedAt = $processResult.finishedAt
        $result.durationMs = $processResult.durationMs
        $result | Add-Member -NotePropertyName stdout -NotePropertyValue (Protect-CicdOutput -Text $processResult.stdout)
        $result | Add-Member -NotePropertyName stderr -NotePropertyValue (Protect-CicdOutput -Text $processResult.stderr)
        $results.Add($result)
    }

    $exitCode = Get-CicdExitCode -Results @($results)
    $reportDirectory = Join-Path $ProjectRoot ".cicd/reports"
    if (-not (Test-Path -LiteralPath $reportDirectory -PathType Container)) {
        New-Item -ItemType Directory -Path $reportDirectory -Force | Out-Null
    }
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss-fff"
    $reportPath = Join-Path $reportDirectory "$stamp-run.json"
    $report = [pscustomobject]@{
        schemaVersion = "1.0"
        toolVersion = "0.5.0-dev"
        project = $plan.project
        projectRoot = $plan.projectRoot
        generatedAt = (Get-Date).ToString("o")
        runId = $runId
        qualityGate = [pscustomobject]@{ evaluated=$qualityGateEvaluated; blocked=$qualityGateBlocked; summary=$qualityGateSummary }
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
) { throw "Identificador de execução inválido." }
    $cicdDirectory = Join-Path $ProjectRoot ".cicd"
    if (Test-Path -LiteralPath $cicdDirectory) {
        $cicdItem = Get-Item -LiteralPath $cicdDirectory -Force
        if (($cicdItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw "O diretório .cicd não pode ser symlink/junction para armazenar resultados de qualidade."
        }
    } else {
        New-Item -ItemType Directory -Path $cicdDirectory -Force | Out-Null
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
    New-Item -ItemType Directory -Path $runDirectory -Force | Out-Null

    $qualityDirectory = Join-Path $runDirectory "quality"
    New-Item -ItemType Directory -Path $qualityDirectory | Out-Null
    $diagnosticsPath = Join-Path $qualityDirectory "diagnostics.json"
    $reportPath = Join-Path $qualityDirectory "quality-gate-result.json"
    $policyPath = Join-Path $cicdDirectory "quality-gate-policy.json"

    # Diagnostics are generated afresh for this run; the legacy shared diagnostics
    # file is deliberately never read by the pipeline gate.
    $audit = Get-CicdStructureAudit -ProjectRoot $ProjectRoot -RulesPath $rulesRelativePath
    ConvertTo-Json -InputObject @($audit.diagnostics) -Depth 12 |
        Set-Content -LiteralPath $diagnosticsPath -Encoding utf8
    $gate = Invoke-CicdQualityGate -DiagnosticsPath $diagnosticsPath -PolicyPath $policyPath -OutputPath $reportPath

    [pscustomobject]@{
        applicable=$true
        passed=[bool]$gate.passed
        diagnosticsPath=$diagnosticsPath
        reportPath=$reportPath
        diagnosticsCount=$gate.diagnosticsCount
        blockingCount=$gate.blockingFindings.Count
        invalidCount=$gate.invalidDiagnosticIndexes.Count
    }
}

function Invoke-CicdPipeline {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][object]$Config,
        [switch]$Approve,
        [ValidateRange(1,86400)][int]$TimeoutSeconds = 600
    )

    $plan = Get-CicdExecutionPlan -ProjectRoot $ProjectRoot -Config $Config
    $results = [System.Collections.Generic.List[object]]::new()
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
                $deliveryResult | Add-Member -NotePropertyName artifacts -NotePropertyValue @($artifact)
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

        $command = Get-Command -Name $adapter.tool -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($null -eq $command) {
            $results.Add((New-CicdResult -Id $step.id -Name $step.name -Status "BLOCKED" -Summary "Executável '$($adapter.tool)' não encontrado."))
            continue
        }

        $processResult = Invoke-CicdProcess -Executable $command.Source -Arguments $adapter.arguments -WorkingDirectory $ProjectRoot -TimeoutSeconds $TimeoutSeconds
        $status = if ($processResult.timedOut -or $processResult.exitCode -ne 0) { "FAILED" } else { "PASSED" }
        $summary = if ($processResult.timedOut) {
            "Tempo limite excedido após $TimeoutSeconds segundo(s)."
        } elseif ($status -eq "PASSED") {
            "Processo concluído com código 0."
        } else {
            "Processo terminou com código $($processResult.exitCode)."
        }

        $result = New-CicdResult -Id $step.id -Name $step.name -Status $status -Summary $summary -Tool $adapter.tool -ExitCode $processResult.exitCode -Command ($adapter.tool + " " + ($adapter.arguments -join " "))
        $result.startedAt = $processResult.startedAt
        $result.finishedAt = $processResult.finishedAt
        $result.durationMs = $processResult.durationMs
        $result | Add-Member -NotePropertyName stdout -NotePropertyValue (Protect-CicdOutput -Text $processResult.stdout)
        $result | Add-Member -NotePropertyName stderr -NotePropertyValue (Protect-CicdOutput -Text $processResult.stderr)
        $results.Add($result)
    }

    $exitCode = Get-CicdExitCode -Results @($results)
    $reportDirectory = Join-Path $ProjectRoot ".cicd/reports"
    if (-not (Test-Path -LiteralPath $reportDirectory -PathType Container)) {
        New-Item -ItemType Directory -Path $reportDirectory -Force | Out-Null
    }
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss-fff"
    $reportPath = Join-Path $reportDirectory "$stamp-run.json"
    $report = [pscustomobject]@{
        schemaVersion = "1.0"
        toolVersion = "0.5.0-dev"
        project = $plan.project
        projectRoot = $plan.projectRoot
        generatedAt = (Get-Date).ToString("o")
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
