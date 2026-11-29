function Get-CicdUpsAllowedAdapters {
    @(
        "python-lint",
        "python-tests",
        "python-build",
        "js-lint",
        "js-tests",
        "js-build",
        "security-secrets",
        "security-vulnerabilities",
        "security-sast",
        "security-supply-chain",
        "php-lint",
        "php-tests",
        "php-build",
        "ruby-lint",
        "ruby-tests",
        "ruby-build",
        "lua-lint",
        "lua-tests",
        "html-lint",
        "css-lint",
        "sql-lint",
        "cpp-configure",
        "cpp-build",
        "cpp-tests",
        "kotlin-check",
        "kotlin-tests",
        "kotlin-build",
        "swift-check",
        "swift-tests",
        "swift-build",
        "dart-check",
        "dart-tests",
        "dart-build",
        "go-vet",
        "go-tests",
        "go-build",
        "rust-format",
        "rust-tests",
        "rust-build",
        "dotnet-format",
        "dotnet-tests",
        "dotnet-build",
        "java-check",
        "java-tests",
        "java-build"
    )
}

function Test-CicdUpsObjectProperties {
    param([Parameter(Mandatory)][System.Collections.IDictionary]$Object,[Parameter(Mandatory)][string[]]$Allowed,[Parameter(Mandatory)][string]$Context)
    foreach ($key in $Object.Keys) {
        if ([string]$key -notin $Allowed) { throw "UPS inválida: propriedade não permitida '$Context.$key'." }
    }
}

function Resolve-CicdUpsPhysicalPath {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Path)

    $fullPath = [System.IO.Path]::GetFullPath($Path)
    $pathRoot = [System.IO.Path]::GetPathRoot($fullPath)
    $separators = [char[]]@([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar)
    $segments = $fullPath.Substring($pathRoot.Length).Split(
        $separators,
        [System.StringSplitOptions]::RemoveEmptyEntries
    )
    $current = $pathRoot

    foreach ($segment in $segments) {
        $current = Join-Path $current $segment
        if (-not (Test-Path -LiteralPath $current)) {
            throw "Caminho UPS inexistente: $current"
        }

        $item = Get-Item -LiteralPath $current -Force -ErrorAction Stop
        if ($item.LinkType) {
            $target = $item.ResolveLinkTarget($true)
            if ($null -eq $target) {
                throw "Não foi possível resolver link simbólico/junction: $current"
            }
            $current = $target.FullName
        } else {
            $current = $item.FullName
        }
    }

    return [System.IO.Path]::GetFullPath($current)
}

function Test-CicdUpsPathWithinRoot {
    param(
        [Parameter(Mandatory)][string]$Candidate,
        [Parameter(Mandatory)][string]$Root
    )

    $relative = [System.IO.Path]::GetRelativePath($Root, $Candidate)
    if ([System.IO.Path]::IsPathRooted($relative) -or $relative -eq ".." -or $relative.StartsWith(".." + [System.IO.Path]::DirectorySeparatorChar) -or $relative.StartsWith(".." + [System.IO.Path]::AltDirectorySeparatorChar)) {
        return $false
    }
    return $true
}

function Get-CicdUpsInspection {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$ProjectRoot
    )

    if (-not (Test-Path -LiteralPath $ProjectRoot -PathType Container)) { throw "Raiz do projeto não encontrada: $ProjectRoot" }
    $fullRoot = Resolve-CicdUpsPhysicalPath -Path $ProjectRoot
    # Resolve relative UPS paths against the physical project root, not the engine process directory.
    $candidatePath = if ([System.IO.Path]::IsPathRooted($Path)) { $Path } else { Join-Path $fullRoot $Path }
    if (-not (Test-Path -LiteralPath $candidatePath -PathType Leaf)) { throw "Arquivo UPS não encontrado: $candidatePath" }
    $fullPath = Resolve-CicdUpsPhysicalPath -Path $candidatePath
    if (-not (Test-CicdUpsPathWithinRoot -Candidate $fullPath -Root $fullRoot)) {
        throw "Arquivo UPS inválido: o caminho físico do documento sai da raiz do projeto."
    }
    $fileInfo = Get-Item -LiteralPath $fullPath -Force -ErrorAction Stop
    if ($fileInfo.Length -gt 1MB) { throw "UPS inválida: o arquivo excede o limite de 1 MB." }
    try {
        $contentBytes = [System.IO.File]::ReadAllBytes($fullPath)
        $contentSha = [System.Security.Cryptography.SHA256]::Create()
        try {
            $contentSha256 = [System.Convert]::ToHexString($contentSha.ComputeHash($contentBytes)).ToLowerInvariant()
        } finally {
            $contentSha.Dispose()
        }
        $rawContent = [System.Text.UTF8Encoding]::new($false, $true).GetString($contentBytes)
        if ($rawContent.Length -gt 0 -and $rawContent[0] -eq [char]0xFEFF) { $rawContent = $rawContent.Substring(1) }
        $ups = ConvertFrom-Json -InputObject $rawContent -AsHashtable -ErrorAction Stop
    } catch { throw "JSON UPS inválido: $($_.Exception.Message)" }
    if ($ups -isnot [System.Collections.IDictionary]) { throw "UPS inválida: a raiz deve ser um objeto JSON." }

    Test-CicdUpsObjectProperties -Object $ups -Allowed @("schemaVersion","kind","project","steps") -Context "root"
    foreach ($key in @("schemaVersion","kind","project","steps")) {
        if (-not $ups.Contains($key)) { throw "UPS inválida: propriedade obrigatória ausente '$key'." }
    }
    if ($ups.schemaVersion -isnot [string]) { throw "UPS inválida: schemaVersion deve ser texto." }
    if ($ups.kind -isnot [string]) { throw "UPS inválida: kind deve ser texto." }
    if ([string]$ups.schemaVersion -ne "1.0") { throw "Versão UPS não suportada: '$($ups.schemaVersion)'. Esperado: '1.0'." }
    if ([string]$ups.kind -ne "universal-pipeline") { throw "UPS inválida: kind deve ser 'universal-pipeline'." }
    if ($ups.project -isnot [System.Collections.IDictionary]) { throw "UPS inválida: project deve ser um objeto." }
    Test-CicdUpsObjectProperties -Object $ups.project -Allowed @("name") -Context "project"
    if (-not $ups.project.Contains("name") -or $ups.project.name -isnot [string] -or [string]::IsNullOrWhiteSpace([string]$ups.project.name)) { throw "UPS inválida: project.name é obrigatório." }
    $projectName = [string]$ups.project.name
    if ($projectName.Length -gt 120) { throw "UPS inválida: project.name deve ter no máximo 120 caracteres." }
    if ($ups.steps -isnot [array] -or $ups.steps.Count -lt 1) { throw "UPS inválida: steps deve ser uma lista com pelo menos uma etapa." }
    if ($ups.steps.Count -gt 500) { throw "UPS inválida: o limite é de 500 etapas por pipeline." }

    $allowedAdapters = @(Get-CicdUpsAllowedAdapters)
    $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $stepById = @{}
    $normalized = [System.Collections.Generic.List[object]]::new()
    foreach ($step in $ups.steps) {
        if ($step -isnot [System.Collections.IDictionary]) { throw "UPS inválida: cada etapa deve ser um objeto." }
        Test-CicdUpsObjectProperties -Object $step -Allowed @("id","name","adapter","enabled","dependsOn","workingDirectory","timeoutSeconds") -Context "steps[]"
        foreach ($key in @("id","name","adapter")) {
            if (-not $step.Contains($key)) { throw "UPS inválida: etapa sem propriedade obrigatória '$key'." }
        }
        if ($step.id -isnot [string] -or $step.name -isnot [string] -or $step.adapter -isnot [string]) { throw "UPS inválida: id, name e adapter devem ser texto." }
        $id = [string]$step.id
        if ($id -notmatch '^[a-z][a-z0-9-]{1,63}$') { throw "UPS inválida: ID de etapa fora do padrão: '$id'." }
        if (-not $seen.Add($id)) { throw "UPS inválida: ID de etapa duplicado '$id'." }
        if ([string]::IsNullOrWhiteSpace([string]$step.name)) { throw "UPS inválida: name vazio na etapa '$id'." }
        $stepName = [string]$step.name
        if ($stepName.Length -gt 120) { throw "UPS inválida: name deve ter no máximo 120 caracteres na etapa '$id'." }
        $adapter = [string]$step.adapter
        if ($adapter -notin $allowedAdapters) { throw "UPS inválida: adapter '$adapter' não está na allowlist." }
        $enabled = $true
        if ($step.Contains("enabled")) {
            if ($step.enabled -isnot [bool]) { throw "UPS inválida: enabled deve ser booleano na etapa '$id'." }
            $enabled = $step.enabled
        }
        $dependsOn = @()
        if ($step.Contains("dependsOn")) {
            if ($step.dependsOn -isnot [array]) { throw "UPS inválida: dependsOn deve ser uma lista na etapa '$id'." }
            foreach ($dependencyValue in $step.dependsOn) { if ($dependencyValue -isnot [string]) { throw "UPS inválida: cada dependência deve ser texto na etapa '$id'." } }
            $dependsOn = @($step.dependsOn)
            if ($dependsOn.Count -gt 500) { throw "UPS inválida: o limite é de 500 dependências por etapa ('$id')." }
            if (@($dependsOn | Select-Object -Unique).Count -ne $dependsOn.Count) { throw "UPS inválida: dependência duplicada na etapa '$id'." }
        }
        $workingDirectory = "."
        if ($step.Contains("workingDirectory")) {
            if ($step.workingDirectory -isnot [string]) { throw "UPS inválida: workingDirectory deve ser texto na etapa '$id'." }
            $workingDirectory = [string]$step.workingDirectory
        }
        if ([string]::IsNullOrWhiteSpace($workingDirectory) -or [System.IO.Path]::IsPathRooted($workingDirectory) -or $workingDirectory -match '(^|[/\\])\.\.([/\\]|$)') {
            throw "UPS inválida: workingDirectory deve ser relativo e permanecer dentro do projeto (etapa '$id')."
        }
        $directoryCandidate = Join-Path $fullRoot $workingDirectory
        if (-not (Test-Path -LiteralPath $directoryCandidate -PathType Container)) {
            throw "UPS inválida: workingDirectory não existe ou não é diretório na etapa '$id'."
        }
        $resolvedDirectory = Resolve-CicdUpsPhysicalPath -Path $directoryCandidate
        if (-not (Test-CicdUpsPathWithinRoot -Candidate $resolvedDirectory -Root $fullRoot)) {
            throw "UPS inválida: workingDirectory sai da raiz física do projeto (etapa '$id')."
        }
        if ($step.Contains("timeoutSeconds") -and ($step.timeoutSeconds -isnot [int] -and $step.timeoutSeconds -isnot [long] -or $step.timeoutSeconds -lt 1 -or $step.timeoutSeconds -gt 3600)) {
            throw "UPS inválida: timeoutSeconds deve ser inteiro entre 1 e 3600 na etapa '$id'."
        }
        $item = [pscustomobject]@{ id=$id; name=$stepName; adapter=$adapter; enabled=$enabled; dependsOn=$dependsOn; workingDirectory=$workingDirectory; timeoutSeconds=$(if ($step.Contains("timeoutSeconds")) { [int]$step.timeoutSeconds } else { $null }) }
        $stepById[$id] = $item
        $normalized.Add($item)
    }

    foreach ($item in $normalized) {
        foreach ($dependency in $item.dependsOn) {
            if (-not $stepById.ContainsKey($dependency)) { throw "UPS inválida: dependência '$dependency' não existe (etapa '$($item.id)')." }
            if (-not $stepById[$dependency].enabled -and $item.enabled) { throw "UPS inválida: etapa ativa '$($item.id)' depende da etapa desabilitada '$dependency'." }
        }
    }

    $visited = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $visiting = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $visit = $null
    $visit = {
        param([string]$Id)
        if ($visiting.Contains($Id)) { throw "UPS inválida: dependência circular detectada envolvendo '$Id'." }
        if ($visited.Contains($Id)) { return }
        [void]$visiting.Add($Id)
        foreach ($dependency in $stepById[$Id].dependsOn) { & $visit $dependency }
        [void]$visiting.Remove($Id)
        [void]$visited.Add($Id)
    }
    foreach ($item in $normalized) { & $visit $item.id }

    [pscustomobject]@{
        schemaVersion = [string]$ups.schemaVersion
        projectName = [string]$ups.project.name
        sourcePath = $fullPath
        contentSha256 = $contentSha256
        stepCount = $normalized.Count
        enabledStepCount = @($normalized | Where-Object enabled).Count
        steps = @($normalized)
        executed = $false
        readOnly = $true
    }
}


function Invoke-CicdUpsPipeline {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$UpsPath,
        [switch]$Approve,
        [ValidatePattern('^[a-fA-F0-9]{64}
    )

    # Re-validate the selected document immediately before planning/execution.
    $inspection = Get-CicdUpsInspection -Path $UpsPath -ProjectRoot $ProjectRoot
    if ($ExpectedSha256) {
        if (-not [string]::Equals($inspection.contentSha256, $ExpectedSha256, [System.StringComparison]::OrdinalIgnoreCase)) {
            throw "UPS foi alterado após a aprovação; revise novamente o documento antes de executar."
        }
    }
    $fullRoot = Resolve-CicdUpsPhysicalPath -Path $ProjectRoot
    $stepById = @{}
    foreach ($step in $inspection.steps) { $stepById[$step.id.ToLowerInvariant()] = $step }

    # Produce a deterministic dependency-first order without invoking any tool.
    $ordered = [System.Collections.Generic.List[object]]::new()
    $visited = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $visiting = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $visit = $null
    $visit = {
        param([string]$Id)
        if ($visiting.Contains($Id)) { throw "UPS inválida: dependência circular detectada envolvendo '$Id'." }
        if ($visited.Contains($Id)) { return }
        [void]$visiting.Add($Id)
        $current = $stepById[$Id.ToLowerInvariant()]
        foreach ($dependency in $current.dependsOn) { & $visit $dependency }
        [void]$visiting.Remove($Id)
        [void]$visited.Add($Id)
        $ordered.Add($current)
    }
    foreach ($step in $inspection.steps) { & $visit $step.id }

    $results = [System.Collections.Generic.List[object]]::new()
    if (-not $Approve) {
        foreach ($step in $ordered) {
            $status = if ($step.enabled) { "SKIPPED" } else { "SKIPPED" }
            $summary = if ($step.enabled) { "Aguardando aprovação explícita; nenhuma ferramenta foi iniciada." } else { "Etapa desabilitada no documento UPS." }
            $results.Add((New-CicdResult -Id $step.id -Name $step.name -Status $status -Summary $summary -Tool $step.adapter))
        }
        return [pscustomobject]@{
            approved = $false
            performed = $false
            plan = $inspection
            results = @($results)
            exitCode = 0
            reportPath = $null
        }
    }

    $statusById = @{}
    foreach ($step in $ordered) {
        $stepKey = $step.id.ToLowerInvariant()
        if (-not $step.enabled) {
            $result = New-CicdResult -Id $step.id -Name $step.name -Status "SKIPPED" -Summary "Etapa desabilitada no documento UPS." -Tool $step.adapter
            $results.Add($result)
            $statusById[$stepKey] = "SKIPPED"
            continue
        }

        $failedDependency = @($step.dependsOn | Where-Object {
            -not $statusById.ContainsKey($_.ToLowerInvariant()) -or $statusById[$_.ToLowerInvariant()] -ne "PASSED"
        })
        if ($failedDependency.Count -gt 0) {
            $result = New-CicdResult -Id $step.id -Name $step.name -Status "BLOCKED" -Summary ("Dependência não concluída com sucesso: " + ($failedDependency -join ", ")) -Tool $step.adapter
            $results.Add($result)
            $statusById[$stepKey] = "BLOCKED"
            continue
        }

        try {
            $directoryCandidate = Join-Path $fullRoot $step.workingDirectory
            $workingDirectory = Resolve-CicdUpsPhysicalPath -Path $directoryCandidate
            if (-not (Test-CicdUpsPathWithinRoot -Candidate $workingDirectory -Root $fullRoot)) {
                throw "Diretório de trabalho saiu da raiz física do projeto."
            }

            $adapter = Get-CicdAdapter -StepId $step.adapter -ProjectRoot $fullRoot
            if ($null -eq $adapter) {
                $result = New-CicdResult -Id $step.id -Name $step.name -Status "NOT_IMPLEMENTED" -Summary "Adaptador não registrado no runtime." -Tool $step.adapter
                $results.Add($result)
                $statusById[$stepKey] = "NOT_IMPLEMENTED"
                continue
            }

            $command = Get-Command -Name $adapter.tool -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($null -eq $command) {
                $result = New-CicdResult -Id $step.id -Name $step.name -Status "BLOCKED" -Summary "Executável '$($adapter.tool)' não encontrado." -Tool $adapter.tool
                $results.Add($result)
                $statusById[$stepKey] = "BLOCKED"
                continue
            }

            $stepTimeout = if ($null -ne $step.timeoutSeconds) { [int]$step.timeoutSeconds } else { $TimeoutSeconds }
            $processResult = Invoke-CicdProcess -Executable $command.Source -Arguments $adapter.arguments -WorkingDirectory $workingDirectory -TimeoutSeconds $stepTimeout
            $status = if ($processResult.timedOut -or $processResult.exitCode -ne 0) { "FAILED" } else { "PASSED" }
            $summary = if ($processResult.timedOut) {
                "Tempo limite excedido após $stepTimeout segundo(s)."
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
            $statusById[$stepKey] = $status
        } catch {
            $result = New-CicdResult -Id $step.id -Name $step.name -Status "FAILED" -Summary ("Falha ao preparar/executar etapa: " + $_.Exception.Message) -Tool $step.adapter
            $results.Add($result)
            $statusById[$stepKey] = "FAILED"
        }
    }

    $exitCode = Get-CicdExitCode -Results @($results)
    $reportDirectory = Join-Path $fullRoot ".cicd/reports"
    if (-not (Test-Path -LiteralPath $reportDirectory -PathType Container)) {
        New-Item -ItemType Directory -Path $reportDirectory -Force | Out-Null
    }
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss-fff"
    $reportPath = Join-Path $reportDirectory "$stamp-ups-run.json"
    $report = [pscustomobject]@{
        schemaVersion = "1.0"
        format = "UPS Adapter Pipeline 1.0"
        project = $inspection.projectName
        projectRoot = $fullRoot
        pipelinePath = $inspection.sourcePath
        generatedAt = (Get-Date).ToString("o")
        approved = $true
        performed = $true
        exitCode = $exitCode
        results = @($results)
    }
    $report | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $reportPath -Encoding utf8

    return [pscustomobject]@{
        approved = $true
        performed = $true
        plan = $inspection
        results = @($results)
        exitCode = $exitCode
        reportPath = $reportPath
    }
}
)][string]$ExpectedSha256,
        [ValidateRange(1,86400)][int]$TimeoutSeconds = 600
    )

    # Re-validate the selected document immediately before planning/execution.
    $inspection = Get-CicdUpsInspection -Path $UpsPath -ProjectRoot $ProjectRoot
    $fullRoot = Resolve-CicdUpsPhysicalPath -Path $ProjectRoot
    $stepById = @{}
    foreach ($step in $inspection.steps) { $stepById[$step.id.ToLowerInvariant()] = $step }

    # Produce a deterministic dependency-first order without invoking any tool.
    $ordered = [System.Collections.Generic.List[object]]::new()
    $visited = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $visiting = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::OrdinalIgnoreCase)
    $visit = $null
    $visit = {
        param([string]$Id)
        if ($visiting.Contains($Id)) { throw "UPS inválida: dependência circular detectada envolvendo '$Id'." }
        if ($visited.Contains($Id)) { return }
        [void]$visiting.Add($Id)
        $current = $stepById[$Id.ToLowerInvariant()]
        foreach ($dependency in $current.dependsOn) { & $visit $dependency }
        [void]$visiting.Remove($Id)
        [void]$visited.Add($Id)
        $ordered.Add($current)
    }
    foreach ($step in $inspection.steps) { & $visit $step.id }

    $results = [System.Collections.Generic.List[object]]::new()
    if (-not $Approve) {
        foreach ($step in $ordered) {
            $status = if ($step.enabled) { "SKIPPED" } else { "SKIPPED" }
            $summary = if ($step.enabled) { "Aguardando aprovação explícita; nenhuma ferramenta foi iniciada." } else { "Etapa desabilitada no documento UPS." }
            $results.Add((New-CicdResult -Id $step.id -Name $step.name -Status $status -Summary $summary -Tool $step.adapter))
        }
        return [pscustomobject]@{
            approved = $false
            performed = $false
            plan = $inspection
            results = @($results)
            exitCode = 0
            reportPath = $null
        }
    }

    $statusById = @{}
    foreach ($step in $ordered) {
        $stepKey = $step.id.ToLowerInvariant()
        if (-not $step.enabled) {
            $result = New-CicdResult -Id $step.id -Name $step.name -Status "SKIPPED" -Summary "Etapa desabilitada no documento UPS." -Tool $step.adapter
            $results.Add($result)
            $statusById[$stepKey] = "SKIPPED"
            continue
        }

        $failedDependency = @($step.dependsOn | Where-Object {
            -not $statusById.ContainsKey($_.ToLowerInvariant()) -or $statusById[$_.ToLowerInvariant()] -ne "PASSED"
        })
        if ($failedDependency.Count -gt 0) {
            $result = New-CicdResult -Id $step.id -Name $step.name -Status "BLOCKED" -Summary ("Dependência não concluída com sucesso: " + ($failedDependency -join ", ")) -Tool $step.adapter
            $results.Add($result)
            $statusById[$stepKey] = "BLOCKED"
            continue
        }

        try {
            $directoryCandidate = Join-Path $fullRoot $step.workingDirectory
            $workingDirectory = Resolve-CicdUpsPhysicalPath -Path $directoryCandidate
            if (-not (Test-CicdUpsPathWithinRoot -Candidate $workingDirectory -Root $fullRoot)) {
                throw "Diretório de trabalho saiu da raiz física do projeto."
            }

            $adapter = Get-CicdAdapter -StepId $step.adapter -ProjectRoot $fullRoot
            if ($null -eq $adapter) {
                $result = New-CicdResult -Id $step.id -Name $step.name -Status "NOT_IMPLEMENTED" -Summary "Adaptador não registrado no runtime." -Tool $step.adapter
                $results.Add($result)
                $statusById[$stepKey] = "NOT_IMPLEMENTED"
                continue
            }

            $command = Get-Command -Name $adapter.tool -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($null -eq $command) {
                $result = New-CicdResult -Id $step.id -Name $step.name -Status "BLOCKED" -Summary "Executável '$($adapter.tool)' não encontrado." -Tool $adapter.tool
                $results.Add($result)
                $statusById[$stepKey] = "BLOCKED"
                continue
            }

            $stepTimeout = if ($null -ne $step.timeoutSeconds) { [int]$step.timeoutSeconds } else { $TimeoutSeconds }
            $processResult = Invoke-CicdProcess -Executable $command.Source -Arguments $adapter.arguments -WorkingDirectory $workingDirectory -TimeoutSeconds $stepTimeout
            $status = if ($processResult.timedOut -or $processResult.exitCode -ne 0) { "FAILED" } else { "PASSED" }
            $summary = if ($processResult.timedOut) {
                "Tempo limite excedido após $stepTimeout segundo(s)."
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
            $statusById[$stepKey] = $status
        } catch {
            $result = New-CicdResult -Id $step.id -Name $step.name -Status "FAILED" -Summary ("Falha ao preparar/executar etapa: " + $_.Exception.Message) -Tool $step.adapter
            $results.Add($result)
            $statusById[$stepKey] = "FAILED"
        }
    }

    $exitCode = Get-CicdExitCode -Results @($results)
    $reportDirectory = Join-Path $fullRoot ".cicd/reports"
    if (-not (Test-Path -LiteralPath $reportDirectory -PathType Container)) {
        New-Item -ItemType Directory -Path $reportDirectory -Force | Out-Null
    }
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss-fff"
    $reportPath = Join-Path $reportDirectory "$stamp-ups-run.json"
    $report = [pscustomobject]@{
        schemaVersion = "1.0"
        format = "UPS Adapter Pipeline 1.0"
        project = $inspection.projectName
        projectRoot = $fullRoot
        pipelinePath = $inspection.sourcePath
        generatedAt = (Get-Date).ToString("o")
        approved = $true
        performed = $true
        exitCode = $exitCode
        results = @($results)
    }
    $report | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $reportPath -Encoding utf8

    return [pscustomobject]@{
        approved = $true
        performed = $true
        plan = $inspection
        results = @($results)
        exitCode = $exitCode
        reportPath = $reportPath
    }
}
