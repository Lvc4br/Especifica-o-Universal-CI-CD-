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
    if ([string]::IsNullOrWhiteSpace($safeMessage)) {
        $safeMessage = "A ferramenta de lint retornou um diagnóstico sem mensagem."
    }
    if ($safeMessage.Length -gt 2000) {
        $safeMessage = $safeMessage.Substring(0, 2000)
    }

    [pscustomobject]@{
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
    if ($trimmedJson -eq "[]") {
        return [pscustomobject]@{ valid = $true; diagnostics = @() }
    }
    if (-not $trimmedJson.StartsWith("[", [System.StringComparison]::Ordinal) -or
        -not $trimmedJson.EndsWith("]", [System.StringComparison]::Ordinal)) {
        $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída JSON do Ruff precisa ser uma lista de diagnósticos."))
        return [pscustomobject]@{ valid = $false; diagnostics = @($diagnostics.ToArray()) }
    }

    try {
        $document = @(ConvertFrom-Json -InputObject $Json -AsHashtable -ErrorAction Stop)
    } catch {
        $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída JSON do Ruff é inválida."))
        return [pscustomobject]@{ valid = $false; diagnostics = @($diagnostics.ToArray()) }
    }

    if ($document -isnot [System.Collections.IList]) {
        $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída JSON do Ruff precisa ser uma lista de diagnósticos."))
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

        $code = [string]$item["code"]
        if ($code -notmatch '^[A-Z][A-Z0-9]{0,31}$') {
            $code = "UNKNOWN"
        }
        $message = [string]$item["message"]
        if ([string]::IsNullOrWhiteSpace($message)) {
            $message = "Ruff reportou a regra $code."
        }

        $filename = [string]$item["filename"]
        $relativePath = $null
        if (-not [string]::IsNullOrWhiteSpace($filename)) {
            try {
                if ([System.IO.Path]::IsPathRooted($filename)) {
                    $fullPath = [System.IO.Path]::GetFullPath($filename)
                    $relativePath = [System.IO.Path]::GetRelativePath($root, $fullPath)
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
                    $valid = $false
                    $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_DIAGNOSTIC_PATH_INVALID" -Message "Ruff retornou um caminho fora do projeto; o caminho foi omitido."))
                    continue
                }
            } catch {
                $valid = $false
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
            tool = "ruff"
        }
        if (-not [string]::IsNullOrWhiteSpace($relativePath)) {
            $diagnostic.file = $relativePath
        }

        $location = $item["location"]
        if ($null -ne $location -and $location -is [System.Collections.IDictionary] -and
            -not [string]::IsNullOrWhiteSpace($relativePath)) {
            foreach ($field in @("row", "column")) {
                $value = $location[$field]
                if (($value -is [long] -or $value -is [int]) -and [long]$value -ge 1 -and [long]$value -le 10000000) {
                    if ($field -eq "row") {
                        $diagnostic.line = [long]$value
                    } else {
                        $diagnostic.column = [long]$value
                    }
                }
            }
        }

        $safeMessage = [string]$diagnostic.message
        if (Get-Command Protect-CicdOutput -ErrorAction SilentlyContinue) {
            $safeMessage = Protect-CicdOutput -Text $safeMessage
        }
        $diagnostic.message = if ($safeMessage.Length -gt 2000) { $safeMessage.Substring(0, 2000) } else { $safeMessage }
        $diagnostics.Add([pscustomobject]$diagnostic)
    }

    [pscustomobject]@{
        valid = $valid
        diagnostics = @($diagnostics.ToArray())
    }
}


function ConvertFrom-CicdRubocopDiagnostics {
    [CmdletBinding()]
    param(
        [AllowEmptyString()][string]$Json,
        [Parameter(Mandatory)][string]$ProjectRoot
    )

    $diagnostics = [System.Collections.Generic.List[object]]::new()
    if ([string]::IsNullOrWhiteSpace($Json)) {
        return [pscustomobject]@{ valid = $false; diagnostics = @((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "O RuboCop não retornou JSON estruturado." -Tool "rubocop")) }
    }
    if ($Json.Length -gt 5MB) {
        return [pscustomobject]@{ valid = $false; diagnostics = @((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_TOO_LARGE" -Message "A saída JSON do RuboCop excedeu 5 MiB." -Tool "rubocop")) }
    }

    try {
        $document = ConvertFrom-Json -InputObject $Json -AsHashtable -ErrorAction Stop
    } catch {
        return [pscustomobject]@{ valid = $false; diagnostics = @((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída JSON do RuboCop é inválida." -Tool "rubocop")) }
    }
    if ($document -isnot [System.Collections.IDictionary]) {
        return [pscustomobject]@{ valid = $false; diagnostics = @((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída JSON do RuboCop não contém a coleção files esperada." -Tool "rubocop")) }
    }
    # Optional/missing JSON fields must be read by key so StrictMode cannot turn
    # malformed external tool output into an unhandled property-access exception.
    $files = $document["files"]
    if ($files -isnot [System.Collections.IList]) {
        return [pscustomobject]@{ valid = $false; diagnostics = @((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída JSON do RuboCop não contém a coleção files esperada." -Tool "rubocop")) }
    }

    $root = [System.IO.Path]::GetFullPath($ProjectRoot)
    $valid = $true
    $count = 0
    foreach ($fileEntry in @($files)) {
        if ($fileEntry -isnot [System.Collections.IDictionary]) {
            $valid = $false
            $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída do RuboCop contém um arquivo sem uma coleção offenses válida." -Tool "rubocop"))
            continue
        }
        $offenses = $fileEntry["offenses"]
        if ($offenses -isnot [System.Collections.IList]) {
            $valid = $false
            $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída do RuboCop contém um arquivo sem uma coleção offenses válida." -Tool "rubocop"))
            continue
        }
        $filename = [string]$fileEntry["path"]
        $relativePath = $null
        try {
            if ([string]::IsNullOrWhiteSpace($filename)) { throw "missing path" }
            if ([System.IO.Path]::IsPathRooted($filename)) {
                $relativePath = [System.IO.Path]::GetRelativePath($root, [System.IO.Path]::GetFullPath($filename))
            } else {
                $relativePath = $filename
            }
            $relativePath = $relativePath.Replace('\', '/')
            $segments = $relativePath -split "/"
            if ($relativePath.StartsWith("/") -or $relativePath -match '^[A-Za-z]:' -or $relativePath.Contains(":") -or
                @($segments | Where-Object { $_ -in @("", ".", "..") }).Count -gt 0) { throw "unsafe path" }
        } catch {
            $valid = $false
            $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_DIAGNOSTIC_PATH_INVALID" -Message "RuboCop retornou um caminho fora do projeto; o caminho foi omitido." -Tool "rubocop"))
            continue
        }

        foreach ($offense in @($offenses)) {
            $count++
            if ($count -gt 10000) {
                $valid = $false
                $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_TOO_MANY" -Message "A saída do RuboCop excedeu o limite de 10000 diagnósticos." -Tool "rubocop"))
                break
            }
            if ($offense -isnot [System.Collections.IDictionary]) {
                $valid = $false
                $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída do RuboCop contém um offense malformado; o registro foi descartado." -Tool "rubocop"))
                continue
            }
            $cop = [string]$offense["cop_name"]
            if ($cop -notmatch '^[A-Za-z][A-Za-z0-9_/:.-]{0,127}$') { $cop = "Unknown" }
            $severity = switch ([string]$offense["severity"]) {
                "fatal" { "error" }
                "error" { "error" }
                "warning" { "warning" }
                "convention" { "warning" }
                "refactor" { "info" }
                "info" { "info" }
                default {
                    $valid = $false
                    $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "O RuboCop retornou uma severidade desconhecida; o diagnóstico foi descartado." -Tool "rubocop"))
                    $null
                }
            }
            if ($null -eq $severity) { continue }
            $message = [string]$offense["message"]
            if ([string]::IsNullOrWhiteSpace($message)) { $message = "RuboCop reportou $cop." }
            $normalizedCop = [regex]::Replace($cop, '[^A-Za-z0-9_]', '_').ToUpperInvariant()
            $diagnostic = [ordered]@{
                schemaVersion = "1.0"
                capability = "lint"
                ruleId = "RUBOCOP_$normalizedCop"
                severity = $severity
                message = $message
                tool = "rubocop"
                file = $relativePath
            }
            # RuboCop omits location for some offense records; hashtable indexing is safe under StrictMode.
            $location = $offense["location"]
            if ($location -is [System.Collections.IDictionary]) {
                foreach ($field in @("start_line", "start_column")) {
                    $value = $location[$field]
                    if (($value -is [int] -or $value -is [long]) -and [long]$value -ge 1 -and [long]$value -le 10000000) {
                        if ($field -eq "start_line") { $diagnostic.line = [long]$value } else { $diagnostic.column = [long]$value }
                    }
                }
            }
            $safeMessage = [string]$diagnostic.message
            if (Get-Command Protect-CicdOutput -ErrorAction SilentlyContinue) { $safeMessage = Protect-CicdOutput -Text $safeMessage }
            $diagnostic.message = if ($safeMessage.Length -gt 2000) { $safeMessage.Substring(0, 2000) } else { $safeMessage }
            $diagnostics.Add([pscustomobject]$diagnostic)
        }
        if ($count -gt 10000) { break }
    }

    [pscustomobject]@{ valid = $valid; diagnostics = @($diagnostics.ToArray()) }
}


function ConvertFrom-CicdStylelintDiagnostics {
    [CmdletBinding()]
    param([AllowEmptyString()][string]$Json,[Parameter(Mandatory)][string]$ProjectRoot)
    $diagnostics = [System.Collections.Generic.List[object]]::new()
    if ([string]::IsNullOrWhiteSpace($Json)) { return [pscustomobject]@{ valid=$false; diagnostics=@((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "O Stylelint não retornou JSON estruturado." -Tool "stylelint")) } }
    if ($Json.Length -gt 5MB) { return [pscustomobject]@{ valid=$false; diagnostics=@((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_TOO_LARGE" -Message "A saída JSON do Stylelint excedeu 5 MiB." -Tool "stylelint")) } }
    $trimmedJson=$Json.Trim()
    if(-not $trimmedJson.StartsWith("[",[System.StringComparison]::Ordinal) -or -not $trimmedJson.EndsWith("]",[System.StringComparison]::Ordinal)){return [pscustomobject]@{valid=$false;diagnostics=@((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída JSON do Stylelint precisa ser uma lista de arquivos." -Tool "stylelint"))}}
    try { $document = @(ConvertFrom-Json -InputObject $Json -AsHashtable -ErrorAction Stop) }
    catch { return [pscustomobject]@{ valid=$false; diagnostics=@((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída JSON do Stylelint é inválida." -Tool "stylelint")) } }
    if ($document.Count -gt 10000) { return [pscustomobject]@{ valid=$false; diagnostics=@((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_TOO_MANY" -Message "A saída do Stylelint excedeu 10000 arquivos." -Tool "stylelint")) } }
    $root=[System.IO.Path]::GetFullPath($ProjectRoot); $valid=$true; $count=0
    foreach($fileEntry in $document) {
        if($fileEntry -isnot [System.Collections.IDictionary]) { $valid=$false; $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída do Stylelint contém um arquivo sem warnings válidos." -Tool "stylelint")); continue }
        $warnings=$fileEntry["warnings"]
        if($warnings -isnot [System.Collections.IList]) { $valid=$false; $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída do Stylelint contém um arquivo sem warnings válidos." -Tool "stylelint")); continue }
        $filename=[string]$fileEntry["source"]; $relativePath=$null
        try {
            if([string]::IsNullOrWhiteSpace($filename)){throw "missing path"}
            if([System.IO.Path]::IsPathRooted($filename)){$relativePath=[System.IO.Path]::GetRelativePath($root,[System.IO.Path]::GetFullPath($filename))}else{$relativePath=$filename}
            $relativePath=$relativePath.Replace('\','/')
            while($relativePath.StartsWith("./",[System.StringComparison]::Ordinal)){$relativePath=$relativePath.Substring(2)}
            $segments=$relativePath -split "/"
            if([string]::IsNullOrWhiteSpace($relativePath) -or $relativePath.StartsWith("/") -or $relativePath -match '^[A-Za-z]:' -or $relativePath.Contains(":") -or @($segments|Where-Object{$_ -in @("",".","..")}).Count -gt 0){throw "unsafe path"}
        } catch { $valid=$false; $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_DIAGNOSTIC_PATH_INVALID" -Message "Stylelint retornou um caminho fora do projeto; o caminho foi omitido." -Tool "stylelint")); continue }
        foreach($warning in @($warnings)) {
            $count++; if($count -gt 10000){$valid=$false;$diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_TOO_MANY" -Message "A saída do Stylelint excedeu 10000 diagnósticos." -Tool "stylelint"));break}
            if($warning -isnot [System.Collections.IDictionary]){$valid=$false;$diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "A saída do Stylelint contém um aviso malformado." -Tool "stylelint"));continue}
            $rule=[string]$warning["rule"]; if($rule -notmatch '^[a-z][a-z0-9-]{0,127}$'){$rule="unknown"}
            $sourceSeverity=[string]$warning["severity"]
            if ([string]::IsNullOrWhiteSpace($sourceSeverity)) {
                $severity="warning"
            } elseif ($sourceSeverity -eq "error") {
                $severity="error"
            } elseif ($sourceSeverity -eq "warning") {
                $severity="warning"
            } else {
                $valid=$false
                $diagnostics.Add((New-CicdLintOutputDiagnostic -RuleId "LINT_OUTPUT_INVALID" -Message "O Stylelint retornou uma severidade desconhecida; o diagnóstico foi descartado." -Tool "stylelint"))
                continue
            }
            $message=[string]$warning["text"]; if([string]::IsNullOrWhiteSpace($message)){$message="Stylelint reportou a regra $rule."}
            $diagnostic=[ordered]@{schemaVersion="1.0";capability="lint";ruleId="STYLELINT_$($rule.Replace('-','_').ToUpperInvariant())";severity=$severity;message=$message;tool="stylelint";file=$relativePath}
            foreach($field in @("line","column")){$value=$warning[$field];if(($value -is [int] -or $value -is [long]) -and [long]$value -ge 1 -and [long]$value -le 10000000){$diagnostic[$field]=[long]$value}}
            $safeMessage=[string]$diagnostic.message; if(Get-Command Protect-CicdOutput -ErrorAction SilentlyContinue){$safeMessage=Protect-CicdOutput -Text $safeMessage}
            $diagnostic.message=if($safeMessage.Length -gt 2000){$safeMessage.Substring(0,2000)}else{$safeMessage}
            $diagnostics.Add([pscustomobject]$diagnostic)
        }
        if($count -gt 10000){break}
    }
    [pscustomobject]@{valid=$valid;diagnostics=@($diagnostics.ToArray())}
}
