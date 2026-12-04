function New-CicdLintOutputDiagnostic {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$RuleId,
        [Parameter(Mandatory)][string]$Message,
        [ValidateSet("error", "warning", "info", "hint")][string]$Severity = "error",
        [string]$Tool = "ruff"
    )

    $safeMessage = $Message
    if (Get-Command Protect-CicdOutput -ErrorAction SilentlyContinue) {
        $safeMessage = Protect-CicdOutput -Text $safeMessage
    }
    if ([string]::IsNullOrWhiteSpace($safeMessage)) { $safeMessage = "A ferramenta de lint retornou um diagnóstico sem mensagem." }
    if ($safeMessage.Length -gt 2000) { $safeMessage = $safeMessage.Substring(0, 2000) }

    return [pscustomobject]@{
        schemaVersion = "1.0"
        capability = "lint"
        ruleId = $RuleId
        severity = $Severity
        message = $safeMessage
        tool = $Tool
    }
}

function ConvertFrom-CicdRuffDiagnostics {
    [CmdletBinding()]
    param(
        [AllowEmptyString()][string]$Json,
        [Parameter(Mandatory)][string]$ProjectRoot
    )

    $diagnostics = [System.Collections.Generic.List[object]]::new()
    if ([string]::IsNullOrWhiteSpace($Json)) {
        return [pscustomobject]@{ valid = $true; diagnostics = @() }
    }
    if ($Json.Length -gt 5MB) {
        $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_TOO_LARGE" -Message "A saída JSON do Ruff excedeu o limite de 5 MiB."))
        return [pscustomobject]@{ valid = $false; diagnostics = @($diagnostics.ToArray()) }
    }
    $trimmedJson = $Json.Trim()
    if ($trimmedJson -match '^\[\s*\]$') {
        return [pscustomobject]@{ valid = $true; diagnostics = @() }
    }
    if (-not $trimmedJson.StartsWith("[", [System.StringComparison]::Ordinal) -or
        -not $trimmedJson.EndsWith("]", [System.StringComparison]::Ordinal)) {
        $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída JSON do Ruff precisa ser uma lista de diagnósticos."))
        return [pscustomobject]@{ valid = $false; diagnostics = @($diagnostics.ToArray()) }
    }

    try {
        $document = ConvertFrom-Json -InputObject $Json -AsHashtable -ErrorAction Stop
    } catch {
        $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída JSON do Ruff é inválida."))
        return [pscustomobject]@{ valid = $false; diagnostics = @($diagnostics.ToArray()) }
    }

    $items = @($document)
    if ($items.Count -gt 10000) {
        $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_TOO_MANY" -Message "A saída do Ruff excedeu o limite de 10000 diagnósticos."))
        return [pscustomobject]@{ valid = $false; diagnostics = @($diagnostics.ToArray()) }
    }

    $root = [System.IO.Path]::GetFullPath($ProjectRoot)
    $valid = $true
    foreach ($item in $items) {
        if ($item -isnot [System.Collections.IDictionary]) {
            $valid = $false
            $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída do Ruff contém um item que não é objeto."))
            continue
        }

        $code = [string]$item.code
        if ($code -notmatch '^[A-Z][A-Z0-9]{0,31}$') { $code = "UNKNOWN" }
        $message = [string]$item.message
        if ([string]::IsNullOrWhiteSpace($message)) { $message = "Ruff reportou a regra $code." }

        $filename = [string]$item.filename
        $relativePath = $null
        if (-not [string]::IsNullOrWhiteSpace($filename)) {
            try {
                if ([System.IO.Path]::IsPathRooted($filename)) {
                    $relativePath = [System.IO.Path]::GetRelativePath($root, [System.IO.Path]::GetFullPath($filename))
                } else {
                    $relativePath = $filename
                }
                $relativePath = $relativePath.Replace('\', '/')
                while ($relativePath.StartsWith("./", [System.StringComparison]::Ordinal)) {
                    $relativePath = $relativePath.Substring(2)
                }
                $segments = $relativePath -split "/"
                $unsafePath = (
                    [string]::IsNullOrWhiteSpace($relativePath) -or
                    $relativePath.StartsWith("/") -or
                    $relativePath -match '^[A-Za-z]:' -or
                    $relativePath.Contains(":") -or
                    @($segments | Where-Object { $_ -in @("", ".", "..") }).Count -gt 0
                )
                if ($unsafePath) {
                    $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_DIAGNOSTIC_PATH_INVALID" -Message "Ruff retornou um caminho fora do projeto; o caminho foi omitido."))
                    continue
                }
            } catch {
                $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_DIAGNOSTIC_PATH_INVALID" -Message "Não foi possível validar o caminho retornado pelo Ruff; o caminho foi omitido."))
                continue
            }
        }

        $diagnostic = [ordered]@{
            schemaVersion = "1.0"
            capability = "lint"
            ruleId = "RUFF_$code"
            severity = "warning"
            message = $message
        }
        if (-not [string]::IsNullOrWhiteSpace($relativePath)) { $diagnostic.file = $relativePath }
        $location = $item.location
        if ($null -ne $location -and $location -is [System.Collections.IDictionary] -and -not [string]::IsNullOrWhiteSpace($relativePath)) {
            foreach ($field in @("row", "column")) {
                $value = $location[$field]
                if (($value -is [long] -or $value -is [int]) -and [long]$value -ge 1 -and [long]$value -le 10000000) {
                    if ($field -eq "row") { $diagnostic.line = [long]$value } else { $diagnostic.column = [long]$value }
                }
            }
        }
        $diagnostic.tool = "ruff"
        $safeMessage = [string]$diagnostic.message
        if (Get-Command Protect-CicdOutput -ErrorAction SilentlyContinue) {
            $safeMessage = Protect-CicdOutput -Text $safeMessage
        }
        $diagnostic.message = if ($safeMessage.Length -gt 2000) { $safeMessage.Substring(0, 2000) } else { $safeMessage }
        $diagnostics.Add([pscustomobject]$diagnostic)
    }

    return [pscustomobject]@{
        valid = $valid
        diagnostics = @($diagnostics.ToArray())
    }
}
) {
        return [pscustomobject]@{ valid = $true; diagnostics = @() }
    }
    if (-not $trimmedJson.StartsWith("[", [System.StringComparison]::Ordinal) -or
        -not $trimmedJson.EndsWith("]", [System.StringComparison]::Ordinal)) {
        $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída JSON do Ruff precisa ser uma lista de diagnósticos."))
        return [pscustomobject]@{ valid = $false; diagnostics = @($diagnostics.ToArray()) }
    }

    try {
        $document = ConvertFrom-Json -InputObject $Json -AsHashtable -ErrorAction Stop
    } catch {
        $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída JSON do Ruff é inválida."))
        return [pscustomobject]@{ valid = $false; diagnostics = @($diagnostics.ToArray()) }
    }

    $items = @($document)
    if ($items.Count -gt 10000) {
        $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_TOO_MANY" -Message "A saída do Ruff excedeu o limite de 10000 diagnósticos."))
        return [pscustomobject]@{ valid = $false; diagnostics = @($diagnostics.ToArray()) }
    }

    $root = [System.IO.Path]::GetFullPath($ProjectRoot)
    $valid = $true
    foreach ($item in $items) {
        if ($item -isnot [System.Collections.IDictionary]) {
            $valid = $false
            $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída do Ruff contém um item que não é objeto."))
            continue
        }

        $code = [string]$item.code
        if ($code -notmatch '^[A-Z][A-Z0-9]{0,31}$') { $code = "UNKNOWN" }
        $message = [string]$item.message
        if ([string]::IsNullOrWhiteSpace($message)) { $message = "Ruff reportou a regra $code." }

        $filename = [string]$item.filename
        $relativePath = $null
        if (-not [string]::IsNullOrWhiteSpace($filename)) {
            try {
                if ([System.IO.Path]::IsPathRooted($filename)) {
                    $relativePath = [System.IO.Path]::GetRelativePath($root, [System.IO.Path]::GetFullPath($filename))
                } else {
                    $relativePath = $filename
                }
                $relativePath = $relativePath.Replace('\', '/')
                while ($relativePath.StartsWith("./", [System.StringComparison]::Ordinal)) {
                    $relativePath = $relativePath.Substring(2)
                }
                $segments = $relativePath -split "/"
                $unsafePath = (
                    [string]::IsNullOrWhiteSpace($relativePath) -or
                    $relativePath.StartsWith("/") -or
                    $relativePath -match '^[A-Za-z]:' -or
                    $relativePath.Contains(":") -or
                    @($segments | Where-Object { $_ -in @("", ".", "..") }).Count -gt 0
                )
                if ($unsafePath) {
                    $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_DIAGNOSTIC_PATH_INVALID" -Message "Ruff retornou um caminho fora do projeto; o caminho foi omitido."))
                    continue
                }
            } catch {
                $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_DIAGNOSTIC_PATH_INVALID" -Message "Não foi possível validar o caminho retornado pelo Ruff; o caminho foi omitido."))
                continue
            }
        }

        $diagnostic = [ordered]@{
            schemaVersion = "1.0"
            capability = "lint"
            ruleId = "RUFF_$code"
            severity = "warning"
            message = $message
        }
        if (-not [string]::IsNullOrWhiteSpace($relativePath)) { $diagnostic.file = $relativePath }
        $location = $item.location
        if ($null -ne $location -and $location -is [System.Collections.IDictionary] -and -not [string]::IsNullOrWhiteSpace($relativePath)) {
            foreach ($field in @("row", "column")) {
                $value = $location[$field]
                if (($value -is [long] -or $value -is [int]) -and [long]$value -ge 1 -and [long]$value -le 10000000) {
                    if ($field -eq "row") { $diagnostic.line = [long]$value } else { $diagnostic.column = [long]$value }
                }
            }
        }
        $diagnostic.tool = "ruff"
        $safeMessage = [string]$diagnostic.message
        if (Get-Command Protect-CicdOutput -ErrorAction SilentlyContinue) {
            $safeMessage = Protect-CicdOutput -Text $safeMessage
        }
        $diagnostic.message = if ($safeMessage.Length -gt 2000) { $safeMessage.Substring(0, 2000) } else { $safeMessage }
        $diagnostics.Add([pscustomobject]$diagnostic)
    }

    return [pscustomobject]@{
        valid = $valid
        diagnostics = @($diagnostics.ToArray())
    }
}
