function Test-CicdQualityDiagnostic {
    param([object]$Diagnostic)
    if ($null -eq $Diagnostic -or $Diagnostic -isnot [System.Management.Automation.PSCustomObject]) { return $false }
    $allowed = @("schemaVersion","capability","ruleId","severity","message","file","line","column","tool","toolVersion","helpUri","suggestion","suppression")
    if (@($Diagnostic.PSObject.Properties.Name | Where-Object { $_ -notin $allowed }).Count -gt 0) { return $false }
    if ($Diagnostic.schemaVersion -ne "1.0" -or $Diagnostic.capability -notin @("lint","code-analysis","structure","test","security","delivery")) { return $false }
    if ([string]$Diagnostic.ruleId -notmatch '^[A-Z][A-Z0-9_]{0,127}$' -or [string]::IsNullOrWhiteSpace([string]$Diagnostic.message) -or $Diagnostic.message.Length -gt 2000) { return $false }
    if ($Diagnostic.severity -notin @("error","warning","info","hint")) { return $false }

    $fileProperty = $Diagnostic.PSObject.Properties["file"]
    if ($null -ne $fileProperty) {
        $path = [string]$fileProperty.Value
        if ([string]::IsNullOrWhiteSpace($path) -or $path.Length -gt 1024 -or $path.StartsWith("/") -or $path -match '^[A-Za-z]:' -or $path.Contains("\") -or $path.Contains(":") -or @($path -split "/" | Where-Object { $_ -in @("",".","..") }).Count -gt 0) { return $false }
    }
    foreach ($field in @("line","column")) {
        $locationProperty = $Diagnostic.PSObject.Properties[$field]
        if ($null -ne $locationProperty -and ($null -eq $fileProperty -or $locationProperty.Value -isnot [long] -and $locationProperty.Value -isnot [int] -or [long]$locationProperty.Value -lt 1 -or [long]$locationProperty.Value -gt 10000000)) { return $false }
    }
    $suppressionProperty = $Diagnostic.PSObject.Properties["suppression"]
    if ($null -ne $suppressionProperty) {
        $suppression = $suppressionProperty.Value
        if ($null -eq $suppression -or $suppression -isnot [System.Management.Automation.PSCustomObject] -or
            [string]::IsNullOrWhiteSpace([string]$suppression.reason) -or $suppression.reason.Length -gt 1000 -or
            @($suppression.PSObject.Properties.Name | Where-Object { $_ -notin @("reason","expiresAt") }).Count -gt 0) { return $false }
        $expiryProperty = $suppression.PSObject.Properties["expiresAt"]
        if ($null -ne $expiryProperty) {
            $expiryValue = $expiryProperty.Value
            # ConvertFrom-Json may eagerly materialize ISO-8601 strings as DateTime.
            # Preserve compatibility with PowerShell 7.2+ while still requiring an explicit timezone.
            if ($expiryValue -is [datetime]) {
                if ($expiryValue.Kind -eq [System.DateTimeKind]::Unspecified) { return $false }
                $expiryText = $expiryValue.ToUniversalTime().ToString("o", [Globalization.CultureInfo]::InvariantCulture)
            } else {
                $expiryText = [string]$expiryValue
            }
            $expiry = [DateTimeOffset]::MinValue
            if (-not [DateTimeOffset]::TryParse($expiryText, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None, [ref]$expiry)) { return $false }
            if ($expiryText -notmatch '(Z|[+-][0-9]{2}:[0-9]{2})
    }
    return $true
}

function Invoke-CicdQualityGate {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$DiagnosticsPath,
        [Parameter(Mandatory)][string]$PolicyPath,
        [string]$OutputPath
    )
    foreach ($path in @($DiagnosticsPath,$PolicyPath)) {
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Arquivo obrigatório não encontrado: $path" }
        if ((Get-Item -LiteralPath $path).Length -gt 5MB) { throw "Arquivo excede o limite de 5 MiB: $path" }
    }
    $diagnostics = @(Get-Content -LiteralPath $DiagnosticsPath -Raw | ConvertFrom-Json -ErrorAction Stop)
    $policy = Get-Content -LiteralPath $PolicyPath -Raw | ConvertFrom-Json -ErrorAction Stop
    if ($diagnostics.Count -gt 10000) { throw "O Quality Gate aceita no máximo 10000 diagnósticos." }
    $allowedPolicy = @("schemaVersion","blockOn","failOnInvalidDiagnostics")
    if (@($policy.PSObject.Properties.Name | Where-Object { $_ -notin $allowedPolicy }).Count -gt 0 -or
        $policy.schemaVersion -ne "1.0" -or $policy.failOnInvalidDiagnostics -ne $true -or
        $policy.blockOn -isnot [System.Array] -or $policy.blockOn.Count -eq 0 -or
        @($policy.blockOn | Where-Object { $_ -notin @("error","warning","info","hint") }).Count -gt 0 -or
        @($policy.blockOn | Select-Object -Unique).Count -ne $policy.blockOn.Count) {
        throw "Política inválida. Exija schemaVersion 1.0, blockOn sem duplicatas e failOnInvalidDiagnostics=true."
    }
    $now = [DateTimeOffset]::UtcNow
    $counts = [ordered]@{ error=0; warning=0; info=0; hint=0 }
    $invalid = [System.Collections.Generic.List[int]]::new()
    $blocking = [System.Collections.Generic.List[object]]::new()
    $suppressed = 0
    for ($i=0; $i -lt $diagnostics.Count; $i++) {
        $item = $diagnostics[$i]
        if (-not (Test-CicdQualityDiagnostic -Diagnostic $item)) { $invalid.Add($i); continue }
        $severity = [string]$item.severity
        $counts[$severity]++
        $isSuppressed = $false
        # StrictMode rejects direct access to absent optional JSON properties.
        # Resolve both optional levels through PSObject.Properties instead.
        $diagnosticSuppressionProperty = $item.PSObject.Properties["suppression"]
        if ($null -ne $diagnosticSuppressionProperty -and $null -ne $diagnosticSuppressionProperty.Value) {
            $diagnosticSuppression = $diagnosticSuppressionProperty.Value
            $suppressionExpiryProperty = $diagnosticSuppression.PSObject.Properties["expiresAt"]
            if ($null -ne $suppressionExpiryProperty -and -not [string]::IsNullOrWhiteSpace([string]$suppressionExpiryProperty.Value)) {
                $expiry = [DateTimeOffset]::Parse([string]$suppressionExpiryProperty.Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None)
                $isSuppressed = $expiry -gt $now
            }
        }
        if ($isSuppressed) { $suppressed++; continue }
        if ($policy.blockOn -contains $severity) {
            $blocking.Add([pscustomobject]@{ index=$i; ruleId=$item.ruleId; severity=$severity; message=$item.message })
        }
    }
    $result = [pscustomobject]@{
        schemaVersion="1.0"; evaluatedAt=$now.ToString("o"); passed=($invalid.Count -eq 0 -and $blocking.Count -eq 0)
        counts=$counts; suppressedCount=$suppressed; invalidDiagnosticIndexes=@($invalid); blockingFindings=@($blocking)
        failOnInvalidDiagnostics=$true; diagnosticsCount=$diagnostics.Count
    }
    if (-not [string]::IsNullOrWhiteSpace($OutputPath)) {
        $parent = Split-Path -Parent $OutputPath
        if ($parent -and -not (Test-Path -LiteralPath $parent -PathType Container)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        $result | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $OutputPath -Encoding utf8
    }
    return $result
}
) { return $false }
        }
    }
    return $true
}

function Invoke-CicdQualityGate {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$DiagnosticsPath,
        [Parameter(Mandatory)][string]$PolicyPath,
        [string]$OutputPath
    )
    foreach ($path in @($DiagnosticsPath,$PolicyPath)) {
        if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw "Arquivo obrigatório não encontrado: $path" }
        if ((Get-Item -LiteralPath $path).Length -gt 5MB) { throw "Arquivo excede o limite de 5 MiB: $path" }
    }
    $diagnostics = @(Get-Content -LiteralPath $DiagnosticsPath -Raw | ConvertFrom-Json -ErrorAction Stop)
    $policy = Get-Content -LiteralPath $PolicyPath -Raw | ConvertFrom-Json -ErrorAction Stop
    if ($diagnostics.Count -gt 10000) { throw "O Quality Gate aceita no máximo 10000 diagnósticos." }
    $allowedPolicy = @("schemaVersion","blockOn","failOnInvalidDiagnostics")
    if (@($policy.PSObject.Properties.Name | Where-Object { $_ -notin $allowedPolicy }).Count -gt 0 -or
        $policy.schemaVersion -ne "1.0" -or $policy.failOnInvalidDiagnostics -ne $true -or
        $policy.blockOn -isnot [System.Array] -or $policy.blockOn.Count -eq 0 -or
        @($policy.blockOn | Where-Object { $_ -notin @("error","warning","info","hint") }).Count -gt 0 -or
        @($policy.blockOn | Select-Object -Unique).Count -ne $policy.blockOn.Count) {
        throw "Política inválida. Exija schemaVersion 1.0, blockOn sem duplicatas e failOnInvalidDiagnostics=true."
    }
    $now = [DateTimeOffset]::UtcNow
    $counts = [ordered]@{ error=0; warning=0; info=0; hint=0 }
    $invalid = [System.Collections.Generic.List[int]]::new()
    $blocking = [System.Collections.Generic.List[object]]::new()
    $suppressed = 0
    for ($i=0; $i -lt $diagnostics.Count; $i++) {
        $item = $diagnostics[$i]
        if (-not (Test-CicdQualityDiagnostic -Diagnostic $item)) { $invalid.Add($i); continue }
        $severity = [string]$item.severity
        $counts[$severity]++
        $isSuppressed = $false
        # StrictMode rejects direct access to absent optional JSON properties.
        # Resolve both optional levels through PSObject.Properties instead.
        $diagnosticSuppressionProperty = $item.PSObject.Properties["suppression"]
        if ($null -ne $diagnosticSuppressionProperty -and $null -ne $diagnosticSuppressionProperty.Value) {
            $diagnosticSuppression = $diagnosticSuppressionProperty.Value
            $suppressionExpiryProperty = $diagnosticSuppression.PSObject.Properties["expiresAt"]
            if ($null -ne $suppressionExpiryProperty -and -not [string]::IsNullOrWhiteSpace([string]$suppressionExpiryProperty.Value)) {
                $expiry = [DateTimeOffset]::Parse([string]$suppressionExpiryProperty.Value, [Globalization.CultureInfo]::InvariantCulture, [Globalization.DateTimeStyles]::None)
                $isSuppressed = $expiry -gt $now
            }
        }
        if ($isSuppressed) { $suppressed++; continue }
        if ($policy.blockOn -contains $severity) {
            $blocking.Add([pscustomobject]@{ index=$i; ruleId=$item.ruleId; severity=$severity; message=$item.message })
        }
    }
    $result = [pscustomobject]@{
        schemaVersion="1.0"; evaluatedAt=$now.ToString("o"); passed=($invalid.Count -eq 0 -and $blocking.Count -eq 0)
        counts=$counts; suppressedCount=$suppressed; invalidDiagnosticIndexes=@($invalid); blockingFindings=@($blocking)
        failOnInvalidDiagnostics=$true; diagnosticsCount=$diagnostics.Count
    }
    if (-not [string]::IsNullOrWhiteSpace($OutputPath)) {
        $parent = Split-Path -Parent $OutputPath
        if ($parent -and -not (Test-Path -LiteralPath $parent -PathType Container)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        $result | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $OutputPath -Encoding utf8
    }
    return $result
}
