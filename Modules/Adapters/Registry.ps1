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
            $adapter.category -notin @("quality", "test", "build", "security", "delivery")) {
            throw "Catálogo de adaptadores inválido: definição ausente, duplicada ou malformada."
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
    return [pscustomobject]@{
        tool = [string]$selected.tool
        arguments = @($selected.arguments)
    }
}
