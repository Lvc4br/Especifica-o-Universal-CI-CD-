$script:CicdAdapterCatalog = $null
$script:CicdAdapterCatalogPath = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot "../../Schemas/adapter-catalog.json"))

function Get-CicdAdapterCatalog {
    [CmdletBinding()]
    param()

    if ($null -ne $script:CicdAdapterCatalog) { return $script:CicdAdapterCatalog }

    $catalogPath = $script:CicdAdapterCatalogPath
    if (-not (Test-Path -LiteralPath $catalogPath -PathType Leaf)) {
        throw "Catálogo de adaptadores não encontrado: $catalogPath"
    }

    try {
        $catalog = Get-Content -LiteralPath $catalogPath -Raw -ErrorAction Stop | ConvertFrom-Json -AsHashtable -ErrorAction Stop
    } catch {
        throw "Catálogo de adaptadores inválido: $($_.Exception.Message)"
    }

    if ($catalog -isnot [System.Collections.IDictionary] -or
        $catalog.schemaVersion -ne "1.0" -or
        $catalog.kind -ne "universal-adapter-catalog" -or
        $catalog.adapters -isnot [array] -or
        $catalog.adapters.Count -lt 1 -or
        $catalog.adapters.Count -gt 500) {
        throw "Catálogo de adaptadores inválido: versão, tipo ou quantidade de adaptadores incorretos."
    }

    $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
    foreach ($adapter in $catalog.adapters) {
        if ($adapter -isnot [System.Collections.IDictionary] -or
            $adapter.id -isnot [string] -or
            $adapter.id -notmatch '^[a-z][a-z0-9-]{1,63}$' -or
            -not $seen.Add([string]$adapter.id) -or
            $adapter.ecosystem -isnot [string] -or
            $adapter.category -notin @("quality", "test", "build", "security", "delivery") -or
            ($adapter.Contains("capability") -and $adapter.capability -notin @("lint", "code-analysis", "build", "test", "security", "delivery")) -or
            ($adapter.Contains("diagnosticsFormat") -and $adapter.diagnosticsFormat -notin @("ruff-json", "rubocop-json", "stylelint-json"))) {
            throw "Catálogo de adaptadores inválido: definição ausente, duplicada ou malformada."
        }
        if ($adapter.Contains("diagnosticsFormat") -and ($adapter.category -ne "quality" -or $adapter.capability -ne "lint")) {
            throw "Catálogo de adaptadores inválido: formato de diagnóstico só pode ser declarado por adaptador de lint."
        }
        if ($adapter.Contains("capability")) {
            $validCapability = switch ([string]$adapter.category) {
                "quality" { $adapter.capability -in @("lint", "code-analysis") }
                "test" { $adapter.capability -eq "test" }
                "build" { $adapter.capability -eq "build" }
                "security" { $adapter.capability -eq "security" }
                "delivery" { $adapter.capability -eq "delivery" }
            }
            if (-not $validCapability) { throw "Catálogo de adaptadores inválido: capability incompatível com category em '$($adapter.id)'." }
        }

        if ($adapter.Contains("variants")) {
            if ($adapter.variants -isnot [array] -or $adapter.variants.Count -lt 1 -or
                $adapter.Contains("tool") -or $adapter.Contains("arguments")) {
                throw "Catálogo de adaptadores inválido: variantes não podem coexistir com tool/arguments estáticos."
            }
            $hasDefault = $false
            foreach ($variant in $adapter.variants) {
                if ($variant -isnot [System.Collections.IDictionary] -or
                    $variant.tool -isnot [string] -or [string]::IsNullOrWhiteSpace($variant.tool) -or
                    $variant.arguments -isnot [array] -or
                    @($variant.arguments | Where-Object { $_ -isnot [string] }).Count -gt 0 -or
                    $variant.when -isnot [System.Collections.IDictionary]) {
                    throw "Catálogo de adaptadores inválido: variante malformada em '$($adapter.id)'."
                }
                if ($variant.when.Contains("fileExists")) {
                    $marker = [string]$variant.when.fileExists
                    if ([string]::IsNullOrWhiteSpace($marker) -or [System.IO.Path]::IsPathRooted($marker) -or
                        $marker -match '(^|[/\\])\.\.([/\\]|$)' -or $variant.when.Count -ne 1) {
                        throw "Catálogo de adaptadores inválido: marcador de projeto inseguro em '$($adapter.id)'."
                    }
                } elseif ($variant.when.Contains("default") -and $variant.when.default -eq $true -and $variant.when.Count -eq 1) {
                    if ($hasDefault) { throw "Catálogo de adaptadores inválido: fallback duplicado em '$($adapter.id)'." }
                    $hasDefault = $true
                } else {
                    throw "Catálogo de adaptadores inválido: condição não suportada em '$($adapter.id)'."
                }
            }
            if (-not $hasDefault) {
                throw "Catálogo de adaptadores inválido: variante condicional sem fallback em '$($adapter.id)'."
            }
        } elseif ($adapter.tool -isnot [string] -or [string]::IsNullOrWhiteSpace($adapter.tool) -or
                  $adapter.arguments -isnot [array] -or
                  @($adapter.arguments | Where-Object { $_ -isnot [string] }).Count -gt 0) {
            throw "Catálogo de adaptadores inválido: tool/arguments ausentes em '$($adapter.id)'."
        }
    }

    $script:CicdAdapterCatalog = $catalog
    return $catalog
}

function Test-CicdAdapterDependencies {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$ProjectRoot,
        [Parameter(Mandatory)][string]$Ecosystem,
        [Parameter(Mandatory)][string]$StepId
    )

    # Preflight is explicitly scoped by adapter step. Never apply one ecosystem's
    # manifest rules to unrelated commands. This is read-only: it never invokes a
    # package manager, imports project modules, or executes repository scripts.
    switch ($Ecosystem) {
        "python" {
            if ($StepId -eq "python-lint") {
                # Ruff is a standalone trusted image tool; project packages are not
                # required to parse and lint source files.
                return [pscustomobject]@{ available=$true; reason=$null }
            }
            if ($StepId -in @("python-tests", "python-build")) {
                return [pscustomobject]@{ available=$false; reason="Dependências Python do projeto ainda não são verificadas com segurança para '$StepId'; requirements e metadados PEP 508 não serão interpretados parcialmente nem instalados automaticamente." }
            }
            return [pscustomobject]@{ available=$false; reason="Etapa Python sem política de preflight aprovada: '$StepId'." }
        }
        "php" {
            if ($StepId -eq "php-build") {
                # composer validate inspects composer.json/lock metadata and does
                # not require vendor/ or execute project lifecycle scripts.
                return [pscustomobject]@{ available=$true; reason=$null }
            }
            if ($StepId -in @("php-lint", "php-tests")) {
                return [pscustomobject]@{ available=$false; reason="Dependências PHP instaladas não são verificadas com segurança para '$StepId'; scripts Composer e vendor/bin não serão executados como preflight nem instalados automaticamente." }
            }
            return [pscustomobject]@{ available=$false; reason="Etapa PHP sem política de preflight aprovada: '$StepId'." }
        }
        "javascript" {
            if ($StepId -notin @("js-lint", "js-tests", "js-build")) {
                return [pscustomobject]@{ available=$false; reason="Etapa JavaScript sem política de preflight aprovada: '$StepId'." }
            }
        }
        default {
            # Preserve existing behavior for ecosystems whose preflight policy is
            # outside this focused change; their dependency support remains documented
            # as incomplete for remote execution.
            return [pscustomobject]@{ available=$true; reason=$null }
        }
    }

    $manifestPath = Join-Path $ProjectRoot "package.json"
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        return [pscustomobject]@{ available=$false; reason="Manifesto package.json ausente; dependências JavaScript não podem ser verificadas." }
    }

    try {
        $manifestItem = Get-Item -LiteralPath $manifestPath -Force -ErrorAction Stop
        if (($manifestItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0 -or $manifestItem.Length -gt 1048576) {
            return [pscustomobject]@{ available=$false; reason="Manifesto package.json é link ou excede o limite de 1 MiB." }
        }
        $manifest = Get-Content -LiteralPath $manifestPath -Raw -ErrorAction Stop | ConvertFrom-Json -AsHashtable -ErrorAction Stop
        if ($manifest -isnot [System.Collections.IDictionary]) {
            return [pscustomobject]@{ available=$false; reason="Manifesto package.json possui estrutura inválida." }
        }
        $requiredPackages = [System.Collections.Generic.List[string]]::new()
        foreach ($section in @("dependencies", "devDependencies", "peerDependencies", "optionalDependencies")) {
            if (-not $manifest.Contains($section)) { continue }
            if ($manifest[$section] -isnot [System.Collections.IDictionary]) {
                return [pscustomobject]@{ available=$false; reason="Seção '$section' inválida no package.json." }
            }
            foreach ($packageName in $manifest[$section].Keys) {
                if ($packageName -isnot [string]) {
                    return [pscustomobject]@{ available=$false; reason="Nome de pacote inválido na seção '$section'." }
                }
                $packageParts = $packageName.Split('/')
                $validPackageName = $false
                if ($packageParts.Count -eq 1) {
                    $validPackageName = $packageParts[0] -match '^[a-z0-9][a-z0-9._-]*
        if ($requiredPackages.Count -eq 0) {
            return [pscustomobject]@{ available=$true; reason=$null }
        }

        $modulesPath = Join-Path $ProjectRoot "node_modules"
        if (-not (Test-Path -LiteralPath $modulesPath)) {
            return [pscustomobject]@{ available=$false; reason="Dependência obrigatória '$($requiredPackages[0])' não encontrada: node_modules não existe. O package.json declara $($requiredPackages.Count) dependência(s) obrigatória(s); instalação automática está desabilitada." }
        }
        $modulesItem = Get-Item -LiteralPath $modulesPath -Force -ErrorAction Stop
        if (-not $modulesItem.PSIsContainer -or ($modulesItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            return [pscustomobject]@{ available=$false; reason="node_modules precisa ser um diretório local, não um symlink/junction." }
        }

        $modulesRoot = [System.IO.Path]::GetFullPath($modulesPath).TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
        foreach ($packageName in $requiredPackages) {
            if ($packageName -notmatch '^(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*$') {
                return [pscustomobject]@{ available=$false; reason="Nome de pacote não suportado na seção de dependências: '$packageName'." }
            }
            $relativeSegments = $packageName.Split('/')
            $packagePath = $modulesPath
            foreach ($segment in $relativeSegments) {
                $packagePath = Join-Path $packagePath $segment
                if (-not (Test-Path -LiteralPath $packagePath -PathType Container)) {
                    return [pscustomobject]@{ available=$false; reason="Dependência obrigatória '$packageName' não encontrada em node_modules." }
                }
                $segmentItem = Get-Item -LiteralPath $packagePath -Force -ErrorAction Stop
                if (($segmentItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                    return [pscustomobject]@{ available=$false; reason="Caminho da dependência '$packageName' contém symlink/junction; resolução por links não é aceita nesta verificação conservadora." }
                }
            }
            $packagePath = [System.IO.Path]::GetFullPath($packagePath)
            if (-not $packagePath.StartsWith($modulesRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
                return [pscustomobject]@{ available=$false; reason="Caminho de pacote fora de node_modules: '$packageName'." }
            }
            $packageManifest = Join-Path $packagePath "package.json"
            if (-not (Test-Path -LiteralPath $packageManifest -PathType Leaf)) {
                return [pscustomobject]@{ available=$false; reason="Manifesto da dependência '$packageName' ausente em node_modules." }
            }
            $packageManifestItem = Get-Item -LiteralPath $packageManifest -Force -ErrorAction Stop
            if (($packageManifestItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0 -or $packageManifestItem.Length -gt 1048576) {
                return [pscustomobject]@{ available=$false; reason="Manifesto da dependência '$packageName' é link ou excede 1 MiB." }
            }
            $installedManifest = Get-Content -LiteralPath $packageManifest -Raw -ErrorAction Stop | ConvertFrom-Json -AsHashtable -ErrorAction Stop
            if ($installedManifest -isnot [System.Collections.IDictionary] -or
                $installedManifest.name -isnot [string] -or
                [string]::IsNullOrWhiteSpace([string]$installedManifest.name) -or
                -not [string]::Equals([string]$installedManifest.name, $packageName, [System.StringComparison]::OrdinalIgnoreCase)) {
                return [pscustomobject]@{ available=$false; reason="Manifesto instalado da dependência '$packageName' possui estrutura inválida." }
            }
        }
        return [pscustomobject]@{ available=$true; reason=$null }
    } catch {
        return [pscustomobject]@{ available=$false; reason="Não foi possível validar package.json com segurança: $($_.Exception.Message)" }
    }
}

function Get-CicdAdapterDefinition {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$StepId,[Parameter(Mandatory)][string]$ProjectRoot)

    $catalog = Get-CicdAdapterCatalog
    $definition = $catalog.adapters | Where-Object { $_.id -ceq $StepId } | Select-Object -First 1
    if ($null -eq $definition) { return $null }

    $selected = $definition
    if ($definition.Contains("variants")) {
        $selected = $null
        $fallback = $null
        foreach ($variant in $definition.variants) {
            if ($variant.when.Contains("fileExists")) {
                $markerPath = Join-Path $ProjectRoot ([string]$variant.when.fileExists)
                if (Test-Path -LiteralPath $markerPath -PathType Leaf) {
                    $selected = $variant
                    break
                }
            } elseif ($variant.when.default -eq $true) {
                $fallback = $variant
            }
        }
        if ($null -eq $selected) { $selected = $fallback }
    }

    if ($null -eq $selected) { return $null }
    $capability = if ($definition.Contains("capability")) {
        [string]$definition.capability
    } else {
        switch ([string]$definition.category) {
            "quality" { "code-analysis" }
            "test" { "test" }
            "build" { "build" }
            "security" { "security" }
            "delivery" { "delivery" }
        }
    }

    return [pscustomobject]@{
        tool = [string]$selected.tool
        ecosystem = [string]$definition.ecosystem
        arguments = @($selected.arguments)
        capability = $capability
        diagnosticsFormat = if ($definition.Contains("diagnosticsFormat")) { [string]$definition.diagnosticsFormat } else { $null }
    }
}

                } elseif ($packageParts.Count -eq 2 -and $packageParts[0].StartsWith('@')) {
                    $scopeName = $packageParts[0].Substring(1)
                    $validPackageName = ($scopeName -match '^[a-z0-9][a-z0-9._-]*
        if ($requiredPackages.Count -eq 0) {
            return [pscustomobject]@{ available=$true; reason=$null }
        }

        $modulesPath = Join-Path $ProjectRoot "node_modules"
        if (-not (Test-Path -LiteralPath $modulesPath)) {
            return [pscustomobject]@{ available=$false; reason="Dependência obrigatória '$($requiredPackages[0])' não encontrada: node_modules não existe. O package.json declara $($requiredPackages.Count) dependência(s) obrigatória(s); instalação automática está desabilitada." }
        }
        $modulesItem = Get-Item -LiteralPath $modulesPath -Force -ErrorAction Stop
        if (-not $modulesItem.PSIsContainer -or ($modulesItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            return [pscustomobject]@{ available=$false; reason="node_modules precisa ser um diretório local, não um symlink/junction." }
        }

        $modulesRoot = [System.IO.Path]::GetFullPath($modulesPath).TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
        foreach ($packageName in $requiredPackages) {
            if ($packageName -notmatch '^(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*$') {
                return [pscustomobject]@{ available=$false; reason="Nome de pacote não suportado na seção de dependências: '$packageName'." }
            }
            $relativeSegments = $packageName.Split('/')
            $packagePath = $modulesPath
            foreach ($segment in $relativeSegments) {
                $packagePath = Join-Path $packagePath $segment
                if (-not (Test-Path -LiteralPath $packagePath -PathType Container)) {
                    return [pscustomobject]@{ available=$false; reason="Dependência obrigatória '$packageName' não encontrada em node_modules." }
                }
                $segmentItem = Get-Item -LiteralPath $packagePath -Force -ErrorAction Stop
                if (($segmentItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                    return [pscustomobject]@{ available=$false; reason="Caminho da dependência '$packageName' contém symlink/junction; resolução por links não é aceita nesta verificação conservadora." }
                }
            }
            $packagePath = [System.IO.Path]::GetFullPath($packagePath)
            if (-not $packagePath.StartsWith($modulesRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
                return [pscustomobject]@{ available=$false; reason="Caminho de pacote fora de node_modules: '$packageName'." }
            }
            $packageManifest = Join-Path $packagePath "package.json"
            if (-not (Test-Path -LiteralPath $packageManifest -PathType Leaf)) {
                return [pscustomobject]@{ available=$false; reason="Manifesto da dependência '$packageName' ausente em node_modules." }
            }
            $packageManifestItem = Get-Item -LiteralPath $packageManifest -Force -ErrorAction Stop
            if (($packageManifestItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0 -or $packageManifestItem.Length -gt 1048576) {
                return [pscustomobject]@{ available=$false; reason="Manifesto da dependência '$packageName' é link ou excede 1 MiB." }
            }
            $installedManifest = Get-Content -LiteralPath $packageManifest -Raw -ErrorAction Stop | ConvertFrom-Json -AsHashtable -ErrorAction Stop
            if ($installedManifest -isnot [System.Collections.IDictionary] -or
                $installedManifest.name -isnot [string] -or
                [string]::IsNullOrWhiteSpace([string]$installedManifest.name) -or
                -not [string]::Equals([string]$installedManifest.name, $packageName, [System.StringComparison]::OrdinalIgnoreCase)) {
                return [pscustomobject]@{ available=$false; reason="Manifesto instalado da dependência '$packageName' possui estrutura inválida." }
            }
        }
        return [pscustomobject]@{ available=$true; reason=$null }
    } catch {
        return [pscustomobject]@{ available=$false; reason="Não foi possível validar package.json com segurança: $($_.Exception.Message)" }
    }
}

function Get-CicdAdapterDefinition {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$StepId,[Parameter(Mandatory)][string]$ProjectRoot)

    $catalog = Get-CicdAdapterCatalog
    $definition = $catalog.adapters | Where-Object { $_.id -ceq $StepId } | Select-Object -First 1
    if ($null -eq $definition) { return $null }

    $selected = $definition
    if ($definition.Contains("variants")) {
        $selected = $null
        $fallback = $null
        foreach ($variant in $definition.variants) {
            if ($variant.when.Contains("fileExists")) {
                $markerPath = Join-Path $ProjectRoot ([string]$variant.when.fileExists)
                if (Test-Path -LiteralPath $markerPath -PathType Leaf) {
                    $selected = $variant
                    break
                }
            } elseif ($variant.when.default -eq $true) {
                $fallback = $variant
            }
        }
        if ($null -eq $selected) { $selected = $fallback }
    }

    if ($null -eq $selected) { return $null }
    $capability = if ($definition.Contains("capability")) {
        [string]$definition.capability
    } else {
        switch ([string]$definition.category) {
            "quality" { "code-analysis" }
            "test" { "test" }
            "build" { "build" }
            "security" { "security" }
            "delivery" { "delivery" }
        }
    }

    return [pscustomobject]@{
        tool = [string]$selected.tool
        ecosystem = [string]$definition.ecosystem
        arguments = @($selected.arguments)
        capability = $capability
        diagnosticsFormat = if ($definition.Contains("diagnosticsFormat")) { [string]$definition.diagnosticsFormat } else { $null }
    }
}
 -and $packageParts[1] -match '^[a-z0-9][a-z0-9._-]*
        if ($requiredPackages.Count -eq 0) {
            return [pscustomobject]@{ available=$true; reason=$null }
        }

        $modulesPath = Join-Path $ProjectRoot "node_modules"
        if (-not (Test-Path -LiteralPath $modulesPath)) {
            return [pscustomobject]@{ available=$false; reason="Dependência obrigatória '$($requiredPackages[0])' não encontrada: node_modules não existe. O package.json declara $($requiredPackages.Count) dependência(s) obrigatória(s); instalação automática está desabilitada." }
        }
        $modulesItem = Get-Item -LiteralPath $modulesPath -Force -ErrorAction Stop
        if (-not $modulesItem.PSIsContainer -or ($modulesItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            return [pscustomobject]@{ available=$false; reason="node_modules precisa ser um diretório local, não um symlink/junction." }
        }

        $modulesRoot = [System.IO.Path]::GetFullPath($modulesPath).TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
        foreach ($packageName in $requiredPackages) {
            if ($packageName -notmatch '^(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*$') {
                return [pscustomobject]@{ available=$false; reason="Nome de pacote não suportado na seção de dependências: '$packageName'." }
            }
            $relativeSegments = $packageName.Split('/')
            $packagePath = $modulesPath
            foreach ($segment in $relativeSegments) {
                $packagePath = Join-Path $packagePath $segment
                if (-not (Test-Path -LiteralPath $packagePath -PathType Container)) {
                    return [pscustomobject]@{ available=$false; reason="Dependência obrigatória '$packageName' não encontrada em node_modules." }
                }
                $segmentItem = Get-Item -LiteralPath $packagePath -Force -ErrorAction Stop
                if (($segmentItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                    return [pscustomobject]@{ available=$false; reason="Caminho da dependência '$packageName' contém symlink/junction; resolução por links não é aceita nesta verificação conservadora." }
                }
            }
            $packagePath = [System.IO.Path]::GetFullPath($packagePath)
            if (-not $packagePath.StartsWith($modulesRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
                return [pscustomobject]@{ available=$false; reason="Caminho de pacote fora de node_modules: '$packageName'." }
            }
            $packageManifest = Join-Path $packagePath "package.json"
            if (-not (Test-Path -LiteralPath $packageManifest -PathType Leaf)) {
                return [pscustomobject]@{ available=$false; reason="Manifesto da dependência '$packageName' ausente em node_modules." }
            }
            $packageManifestItem = Get-Item -LiteralPath $packageManifest -Force -ErrorAction Stop
            if (($packageManifestItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0 -or $packageManifestItem.Length -gt 1048576) {
                return [pscustomobject]@{ available=$false; reason="Manifesto da dependência '$packageName' é link ou excede 1 MiB." }
            }
            $installedManifest = Get-Content -LiteralPath $packageManifest -Raw -ErrorAction Stop | ConvertFrom-Json -AsHashtable -ErrorAction Stop
            if ($installedManifest -isnot [System.Collections.IDictionary] -or
                $installedManifest.name -isnot [string] -or
                [string]::IsNullOrWhiteSpace([string]$installedManifest.name) -or
                -not [string]::Equals([string]$installedManifest.name, $packageName, [System.StringComparison]::OrdinalIgnoreCase)) {
                return [pscustomobject]@{ available=$false; reason="Manifesto instalado da dependência '$packageName' possui estrutura inválida." }
            }
        }
        return [pscustomobject]@{ available=$true; reason=$null }
    } catch {
        return [pscustomobject]@{ available=$false; reason="Não foi possível validar package.json com segurança: $($_.Exception.Message)" }
    }
}

function Get-CicdAdapterDefinition {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$StepId,[Parameter(Mandatory)][string]$ProjectRoot)

    $catalog = Get-CicdAdapterCatalog
    $definition = $catalog.adapters | Where-Object { $_.id -ceq $StepId } | Select-Object -First 1
    if ($null -eq $definition) { return $null }

    $selected = $definition
    if ($definition.Contains("variants")) {
        $selected = $null
        $fallback = $null
        foreach ($variant in $definition.variants) {
            if ($variant.when.Contains("fileExists")) {
                $markerPath = Join-Path $ProjectRoot ([string]$variant.when.fileExists)
                if (Test-Path -LiteralPath $markerPath -PathType Leaf) {
                    $selected = $variant
                    break
                }
            } elseif ($variant.when.default -eq $true) {
                $fallback = $variant
            }
        }
        if ($null -eq $selected) { $selected = $fallback }
    }

    if ($null -eq $selected) { return $null }
    $capability = if ($definition.Contains("capability")) {
        [string]$definition.capability
    } else {
        switch ([string]$definition.category) {
            "quality" { "code-analysis" }
            "test" { "test" }
            "build" { "build" }
            "security" { "security" }
            "delivery" { "delivery" }
        }
    }

    return [pscustomobject]@{
        tool = [string]$selected.tool
        ecosystem = [string]$definition.ecosystem
        arguments = @($selected.arguments)
        capability = $capability
        diagnosticsFormat = if ($definition.Contains("diagnosticsFormat")) { [string]$definition.diagnosticsFormat } else { $null }
    }
}
)
                }
                if (-not $validPackageName) {
                    return [pscustomobject]@{ available=$false; reason="Nome de pacote inválido ou não suportado na seção '$section': '$packageName'." }
                }
                $dependencySpec = $manifest[$section][$packageName]
                if ($dependencySpec -isnot [string] -or [string]::IsNullOrWhiteSpace($dependencySpec)) {
                    return [pscustomobject]@{ available=$false; reason="Especificação da dependência '$packageName' deve ser uma string não vazia na seção '$section'." }
                }
                if ($section -ne "optionalDependencies") {
                    $requiredPackages.Add([string]$packageName)
                }
            }
        }
        if ($requiredPackages.Count -eq 0) {
            return [pscustomobject]@{ available=$true; reason=$null }
        }

        $modulesPath = Join-Path $ProjectRoot "node_modules"
        if (-not (Test-Path -LiteralPath $modulesPath)) {
            return [pscustomobject]@{ available=$false; reason="Dependência obrigatória '$($requiredPackages[0])' não encontrada: node_modules não existe. O package.json declara $($requiredPackages.Count) dependência(s) obrigatória(s); instalação automática está desabilitada." }
        }
        $modulesItem = Get-Item -LiteralPath $modulesPath -Force -ErrorAction Stop
        if (-not $modulesItem.PSIsContainer -or ($modulesItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
            return [pscustomobject]@{ available=$false; reason="node_modules precisa ser um diretório local, não um symlink/junction." }
        }

        $modulesRoot = [System.IO.Path]::GetFullPath($modulesPath).TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
        foreach ($packageName in $requiredPackages) {
            if ($packageName -notmatch '^(?:@[a-z0-9][a-z0-9._-]*/)?[a-z0-9][a-z0-9._-]*$') {
                return [pscustomobject]@{ available=$false; reason="Nome de pacote não suportado na seção de dependências: '$packageName'." }
            }
            $relativeSegments = $packageName.Split('/')
            $packagePath = $modulesPath
            foreach ($segment in $relativeSegments) {
                $packagePath = Join-Path $packagePath $segment
                if (-not (Test-Path -LiteralPath $packagePath -PathType Container)) {
                    return [pscustomobject]@{ available=$false; reason="Dependência obrigatória '$packageName' não encontrada em node_modules." }
                }
                $segmentItem = Get-Item -LiteralPath $packagePath -Force -ErrorAction Stop
                if (($segmentItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
                    return [pscustomobject]@{ available=$false; reason="Caminho da dependência '$packageName' contém symlink/junction; resolução por links não é aceita nesta verificação conservadora." }
                }
            }
            $packagePath = [System.IO.Path]::GetFullPath($packagePath)
            if (-not $packagePath.StartsWith($modulesRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
                return [pscustomobject]@{ available=$false; reason="Caminho de pacote fora de node_modules: '$packageName'." }
            }
            $packageManifest = Join-Path $packagePath "package.json"
            if (-not (Test-Path -LiteralPath $packageManifest -PathType Leaf)) {
                return [pscustomobject]@{ available=$false; reason="Manifesto da dependência '$packageName' ausente em node_modules." }
            }
            $packageManifestItem = Get-Item -LiteralPath $packageManifest -Force -ErrorAction Stop
            if (($packageManifestItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0 -or $packageManifestItem.Length -gt 1048576) {
                return [pscustomobject]@{ available=$false; reason="Manifesto da dependência '$packageName' é link ou excede 1 MiB." }
            }
            $installedManifest = Get-Content -LiteralPath $packageManifest -Raw -ErrorAction Stop | ConvertFrom-Json -AsHashtable -ErrorAction Stop
            if ($installedManifest -isnot [System.Collections.IDictionary] -or
                $installedManifest.name -isnot [string] -or
                [string]::IsNullOrWhiteSpace([string]$installedManifest.name) -or
                -not [string]::Equals([string]$installedManifest.name, $packageName, [System.StringComparison]::OrdinalIgnoreCase)) {
                return [pscustomobject]@{ available=$false; reason="Manifesto instalado da dependência '$packageName' possui estrutura inválida." }
            }
        }
        return [pscustomobject]@{ available=$true; reason=$null }
    } catch {
        return [pscustomobject]@{ available=$false; reason="Não foi possível validar package.json com segurança: $($_.Exception.Message)" }
    }
}

function Get-CicdAdapterDefinition {
    [CmdletBinding()]
    param([Parameter(Mandatory)][string]$StepId,[Parameter(Mandatory)][string]$ProjectRoot)

    $catalog = Get-CicdAdapterCatalog
    $definition = $catalog.adapters | Where-Object { $_.id -ceq $StepId } | Select-Object -First 1
    if ($null -eq $definition) { return $null }

    $selected = $definition
    if ($definition.Contains("variants")) {
        $selected = $null
        $fallback = $null
        foreach ($variant in $definition.variants) {
            if ($variant.when.Contains("fileExists")) {
                $markerPath = Join-Path $ProjectRoot ([string]$variant.when.fileExists)
                if (Test-Path -LiteralPath $markerPath -PathType Leaf) {
                    $selected = $variant
                    break
                }
            } elseif ($variant.when.default -eq $true) {
                $fallback = $variant
            }
        }
        if ($null -eq $selected) { $selected = $fallback }
    }

    if ($null -eq $selected) { return $null }
    $capability = if ($definition.Contains("capability")) {
        [string]$definition.capability
    } else {
        switch ([string]$definition.category) {
            "quality" { "code-analysis" }
            "test" { "test" }
            "build" { "build" }
            "security" { "security" }
            "delivery" { "delivery" }
        }
    }

    return [pscustomobject]@{
        tool = [string]$selected.tool
        ecosystem = [string]$definition.ecosystem
        arguments = @($selected.arguments)
        capability = $capability
        diagnosticsFormat = if ($definition.Contains("diagnosticsFormat")) { [string]$definition.diagnosticsFormat } else { $null }
    }
}
