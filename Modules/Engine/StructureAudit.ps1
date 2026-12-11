function ConvertTo-CicdStructureRelativePath {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$Value)
    $candidate = $Value.Replace('\', '/')
    if ([string]::IsNullOrWhiteSpace($candidate) -or $candidate.StartsWith("/") -or $candidate -match "^[A-Za-z]:" -or $candidate -match "(^|/)\.\.?(/|$)" -or $candidate.Contains(":")) {
        throw "Caminho de regra inválido: '$Value'. Use um caminho relativo dentro do projeto."
    }
    $segments = @($candidate -split "/")
    if (@($segments | Where-Object { [string]::IsNullOrWhiteSpace($_) }).Count -gt 0) {
        throw "Caminho de regra inválido: '$Value'. Segmentos vazios não são permitidos."
    }
    return ($segments -join "/")
}

function Get-CicdStructureAudit {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [string]$RulesPath,
        [ValidateRange(1,100000)][int]$MaxEntries = 10000
    )
    $root = [System.IO.Path]::GetFullPath($ProjectRoot)
    if (-not (Test-Path -LiteralPath $root -PathType Container)) { throw "Diretório do projeto não encontrado: $root" }
    $rootItem = Get-Item -LiteralPath $root -Force
    if ($rootItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw "A raiz do projeto não pode ser symlink/junction para auditoria estrutural." }

    $rules = [pscustomobject]@{ schemaVersion="1.0"; requiredFiles=@(); requiredDirectories=@(); forbiddenPaths=@(); forbiddenPathPrefixes=@() }
    $rulesFullPath = $null
    if (-not [string]::IsNullOrWhiteSpace($RulesPath)) {
        $rulesFullPath = if ([System.IO.Path]::IsPathRooted($RulesPath)) { [System.IO.Path]::GetFullPath($RulesPath) } else { [System.IO.Path]::GetFullPath((Join-Path $root $RulesPath)) }
        $rootPrefix = $root.TrimEnd([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
        $pathComparison = if ($IsWindows) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
        if (-not $rulesFullPath.StartsWith($rootPrefix, $pathComparison)) { throw "O arquivo de regras deve estar dentro da raiz do projeto." }
        $relativeRulesPath = [System.IO.Path]::GetRelativePath($root, $rulesFullPath)
        $rulesCursor = $root
        foreach ($segment in ($relativeRulesPath -split '[/\\\\]')) {
            $rulesCursor = Join-Path $rulesCursor $segment
            if (Test-Path -LiteralPath $rulesCursor) {
                $rulesItem = Get-Item -LiteralPath $rulesCursor -Force
                if ($rulesItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw "O caminho do arquivo de regras não pode atravessar symlink/junction: $rulesCursor" }
            }
        }
        if (Test-Path -LiteralPath $rulesFullPath -PathType Leaf) {
            try { $rules = Get-Content -LiteralPath $rulesFullPath -Raw | ConvertFrom-Json -ErrorAction Stop } catch { throw "JSON de regras estruturais inválido: $($_.Exception.Message)" }
            if ($rules.schemaVersion -ne "1.0") { throw "Versão de regras não suportada. Esperado: 1.0." }
            if ((Get-Item -LiteralPath $rulesFullPath).Length -gt 1048576) { throw "Arquivo de regras estruturais excede 1 MiB." }
            foreach ($property in @("requiredFiles","requiredDirectories","forbiddenPaths")) {
                if ($rules.PSObject.Properties.Name -notcontains $property) { throw "Regras inválidas: propriedade obrigatória ausente '$property'." }
                if ($rules.$property -isnot [System.Array]) { throw "Regras inválidas: '$property' deve ser uma lista." }
            }
            foreach ($property in @("requiredFiles","requiredDirectories","forbiddenPaths","forbiddenPathPrefixes")) {
                if ($rules.PSObject.Properties.Name -notcontains $property) { continue }
                if ($rules.$property -isnot [System.Array]) { throw "Regras inválidas: propriedade '$property' deve ser uma lista." }
                if ($rules.$property.Count -gt 500) { throw "Regras inválidas: '$property' excede 500 entradas." }
                if (@($rules.$property | Where-Object { $_ -isnot [string] }).Count -gt 0) { throw "Regras inválidas: '$property' deve conter somente strings." }
            }
            $allowed = @("schemaVersion","requiredFiles","requiredDirectories","forbiddenPaths","forbiddenPathPrefixes")
            foreach ($property in $rules.PSObject.Properties.Name) { if ($property -notin $allowed) { throw "Propriedade de regra não permitida: '$property'." } }
        } else {
            $rules = [pscustomobject]@{ schemaVersion="1.0"; requiredFiles=@(); requiredDirectories=@(); forbiddenPaths=@() }
        }
    }

    $requiredFiles = @($rules.requiredFiles | ForEach-Object { ConvertTo-CicdStructureRelativePath -Value ([string]$_) })
    $requiredDirectories = @($rules.requiredDirectories | ForEach-Object { ConvertTo-CicdStructureRelativePath -Value ([string]$_) })
    $forbiddenPaths = @($rules.forbiddenPaths | ForEach-Object { ConvertTo-CicdStructureRelativePath -Value ([string]$_) })
    $forbiddenPathPrefixes = @()
    if ($rules.PSObject.Properties.Name -contains "forbiddenPathPrefixes") {
        $forbiddenPathPrefixes = @($rules.forbiddenPathPrefixes | ForEach-Object { ConvertTo-CicdStructureRelativePath -Value ([string]$_) })
    }

    $pathComparer = if ($IsWindows) { [System.StringComparer]::OrdinalIgnoreCase } else { [System.StringComparer]::Ordinal }
    $files = [System.Collections.Generic.HashSet[string]]::new($pathComparer)
    $directories = [System.Collections.Generic.HashSet[string]]::new($pathComparer)
    $links = [System.Collections.Generic.HashSet[string]]::new($pathComparer)
    $findings = [System.Collections.Generic.List[object]]::new()
    $pending = [System.Collections.Generic.Stack[string]]::new()
    $pending.Push($root)
    $scanned = 0
    $excludedDirectories = [System.Collections.Generic.HashSet[string]]::new($pathComparer)
    foreach ($excludedName in @(".git", "node_modules", ".venv", "venv", "bin", "obj", "dist", "build", "target", "vendor", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache", ".gradle", ".dart_tool", "coverage")) { [void]$excludedDirectories.Add($excludedName) }

    # Exclude tool-managed state so reports, plans, archives and prior run diagnostics
    # cannot recursively affect later structure audits.
    $excludedStateDirectories = [System.Collections.Generic.HashSet[string]]::new($pathComparer)
    foreach ($statePath in @(".cicd/runs", ".cicd/reports", ".cicd/artifacts", ".cicd/plans", ".cicd/quality")) {
        [void]$excludedStateDirectories.Add($statePath)
    }
    while ($pending.Count -gt 0) {
        $current = $pending.Pop()
        foreach ($entry in @(Get-ChildItem -LiteralPath $current -Force -ErrorAction Stop)) {
            $scanned++
            if ($scanned -gt $MaxEntries) { throw "Auditoria estrutural excedeu o limite de $MaxEntries entradas." }
            $relative = [System.IO.Path]::GetRelativePath($root, $entry.FullName).Replace('\', '/')
            if ($excludedStateDirectories.Contains($relative) -and (($entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0)) { continue }
            if ($entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) {
                [void]$links.Add($relative)
                $findings.Add([pscustomobject]@{ capability="structure"; ruleId="STRUCTURE_SYMLINK_SKIPPED"; severity="warning"; path=$relative; message="Link simbólico/junction ignorado; o auditor não segue reparse points." })
                continue
            }
            if ($entry.PSIsContainer) {
                if ($excludedDirectories.Contains($entry.Name)) { continue }
                [void]$directories.Add($relative)
                $pending.Push($entry.FullName)
            } else {
                [void]$files.Add($relative)
            }
        }
    }

    foreach ($path in $requiredFiles) {
        if (-not $files.Contains($path)) { $findings.Add([pscustomobject]@{ capability="structure"; ruleId="STRUCTURE_REQUIRED_FILE"; severity="error"; path=$path; message="Arquivo obrigatório não encontrado." }) }
    }
    foreach ($path in $requiredDirectories) {
        if (-not $directories.Contains($path)) { $findings.Add([pscustomobject]@{ capability="structure"; ruleId="STRUCTURE_REQUIRED_DIRECTORY"; severity="error"; path=$path; message="Diretório obrigatório não encontrado." }) }
    }
    foreach ($path in $forbiddenPaths) {
        if ($files.Contains($path) -or $directories.Contains($path) -or $links.Contains($path)) { $findings.Add([pscustomobject]@{ capability="structure"; ruleId="STRUCTURE_FORBIDDEN_PATH"; severity="error"; path=$path; message="Caminho proibido encontrado." }) }
    }
    foreach ($prefix in $forbiddenPathPrefixes) {
        $prefixMatch = $prefix + "/"
        $comparison = if ($IsWindows) { [System.StringComparison]::OrdinalIgnoreCase } else { [System.StringComparison]::Ordinal }
        foreach ($observedPath in (@($files) + @($directories) + @($links))) {
            if ($pathComparer.Equals($observedPath, $prefix) -or $observedPath.StartsWith($prefixMatch, $comparison)) {
                $findings.Add([pscustomobject]@{ capability="structure"; ruleId="STRUCTURE_FORBIDDEN_PATH_PREFIX"; severity="error"; path=$observedPath; message="Caminho dentro do prefixo arquitetural proibido '$prefix'." })
            }
        }
    }
    $diagnostics = @($findings | ForEach-Object {
        $diagnostic = [ordered]@{
            schemaVersion="1.0"
            capability="structure"
            ruleId=$_.ruleId
            severity=$_.severity
            message=$_.message
            tool="universal-quality-engine"
            toolVersion="0.5.0-dev"
        }
        $candidatePath = [string]$_.path
        if ($candidatePath -notmatch '(^/|^[A-Za-z]:|\\|:|//|(^|/)\.\.?(/|$)|[\x00-\x1F\x7F])') {
            $diagnostic.file = $candidatePath
        }
        [pscustomobject]$diagnostic
    })
    [pscustomobject]@{
        schemaVersion="1.0"
        capability="structure"
        projectRoot=$root
        rulesPath=$rulesFullPath
        rulesConfigured=($null -ne $rulesFullPath -and (Test-Path -LiteralPath $rulesFullPath -PathType Leaf))
        scannedEntries=$scanned
        fileCount=$files.Count
        directoryCount=$directories.Count
        findings=@($findings)
        diagnostics=$diagnostics
        errorCount=@($findings | Where-Object severity -eq "error").Count
        warningCount=@($findings | Where-Object severity -eq "warning").Count
        performed=$true
        readOnly=$true
    }
}
