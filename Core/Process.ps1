if (-not ("UniversalCicdOutputBudget" -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

public sealed class UniversalCicdOutputBudget
{
    private int remaining;
    private int exceeded;

    public UniversalCicdOutputBudget(int maximumCharacters)
    {
        if (maximumCharacters < 1) throw new ArgumentOutOfRangeException("maximumCharacters");
        remaining = maximumCharacters;
    }

    public bool Exceeded { get { return Volatile.Read(ref exceeded) != 0; } }

    public int Take(int requested)
    {
        while (true)
        {
            int current = Volatile.Read(ref remaining);
            int accepted = Math.Min(current, requested);
            if (Interlocked.CompareExchange(ref remaining, current - accepted, current) == current)
            {
                if (accepted < requested) Interlocked.Exchange(ref exceeded, 1);
                return accepted;
            }
        }
    }

    public static async Task<string> ReadBoundedAsync(StreamReader reader, UniversalCicdOutputBudget budget)
    {
        char[] buffer = new char[4096];
        StringBuilder captured = new StringBuilder();
        int read;
        try
        {
            while ((read = await reader.ReadAsync(buffer, 0, buffer.Length).ConfigureAwait(false)) > 0)
            {
                int accepted = budget.Take(read);
                if (accepted > 0) captured.Append(buffer, 0, accepted);
            }
        }
        catch (ObjectDisposedException) { }
        catch (IOException) { }
        return captured.ToString();
    }
}
"@
}

function Invoke-CicdProcess {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Executable,
        [Parameter(Mandatory)][string[]]$Arguments,
        [Parameter(Mandatory)][string]$WorkingDirectory,
        [ValidateRange(1, 86400)][int]$TimeoutSeconds = 600,
        [ValidateRange(1024, 10000000)][int]$MaxOutputCharacters = 1000000
    )

    if (-not (Test-Path -LiteralPath $WorkingDirectory -PathType Container)) {
        throw "Diretório de trabalho inválido: $WorkingDirectory"
    }
    if (-not [System.IO.Path]::IsPathRooted($Executable) -or -not (Test-Path -LiteralPath $Executable -PathType Leaf)) {
        throw "O executável precisa ser um caminho absoluto existente."
    }

    $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = [System.IO.Path]::GetFullPath($Executable)
    $startInfo.WorkingDirectory = [System.IO.Path]::GetFullPath($WorkingDirectory)
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    foreach ($argument in $Arguments) { [void]$startInfo.ArgumentList.Add([string]$argument) }

    $process = [System.Diagnostics.Process]::new()
    $process.StartInfo = $startInfo
    $startedAt = Get-Date
    $timer = [System.Diagnostics.Stopwatch]::StartNew()
    try {
        if (-not $process.Start()) { throw "Não foi possível iniciar o processo." }

        # Both streams are drained concurrently in fixed-size chunks. The shared
        # budget caps retained output while still draining pipes after truncation.
        $budget = [UniversalCicdOutputBudget]::new($MaxOutputCharacters)
        $stdoutTask = [UniversalCicdOutputBudget]::ReadBoundedAsync($process.StandardOutput, $budget)
        $stderrTask = [UniversalCicdOutputBudget]::ReadBoundedAsync($process.StandardError, $budget)
        $deadline = [System.Diagnostics.Stopwatch]::StartNew()
        $completed = $false
        $terminationRequested = $false
        $terminationTimedOut = $false
        $processTimedOut = $false
        $streamDrainTimedOut = $false

        while (-not $completed) {
            $completed = $process.WaitForExit(100)
            if ($budget.Exceeded -and -not $terminationRequested -and -not $completed) {
                try { $process.Kill($true) } catch { try { $process.Kill() } catch {} }
                $terminationRequested = $true
            }
            if (-not $completed -and $deadline.Elapsed.TotalSeconds -ge $TimeoutSeconds) {
                $processTimedOut = $true
                try { $process.Kill($true) } catch { try { $process.Kill() } catch {} }
                $terminationRequested = $true
                $completed = $process.WaitForExit(5000)
                if (-not $completed) { $terminationTimedOut = $true }
                break
            }
        }

        if ($completed) {
            # A descendant may inherit redirected handles and keep the pipes open
            # after the root process exits. Bound stream draining independently.
            $drainTasks = [System.Threading.Tasks.Task[]]@($stdoutTask, $stderrTask)
            if (-not [System.Threading.Tasks.Task]::WaitAll($drainTasks, 2000)) {
                $streamDrainTimedOut = $true
                try { $process.StandardOutput.Close() } catch {}
                try { $process.StandardError.Close() } catch {}
                [void][System.Threading.Tasks.Task]::WaitAll($drainTasks, 1000)
            }
        } else {
            # Never perform an unbounded wait after requesting termination.
            try { $process.StandardOutput.Close() } catch {}
            try { $process.StandardError.Close() } catch {}
            [void][System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]@($stdoutTask, $stderrTask), 1000)
        }

        $timer.Stop()
        $stdout = if ($stdoutTask.IsCompleted -and -not $stdoutTask.IsFaulted) { $stdoutTask.GetAwaiter().GetResult() } else { "" }
        $stderr = if ($stderrTask.IsCompleted -and -not $stderrTask.IsFaulted) { $stderrTask.GetAwaiter().GetResult() } else { "" }
        [pscustomobject]@{
            executable = $startInfo.FileName
            arguments = @($Arguments)
            workingDirectory = $startInfo.WorkingDirectory
            startedAt = $startedAt.ToString("o")
            finishedAt = (Get-Date).ToString("o")
            durationMs = [long]$timer.ElapsedMilliseconds
            timedOut = $processTimedOut -or (-not $completed) -or $streamDrainTimedOut -or $terminationTimedOut
            processTerminationTimedOut = [bool]$terminationTimedOut
            streamDrainTimedOut = [bool]$streamDrainTimedOut
            outputLimitExceeded = [bool]$budget.Exceeded
            outputLimitCharacters = $MaxOutputCharacters
            exitCode = if ($completed -and -not $processTimedOut) { [int]$process.ExitCode } else { $null }
            stdout = $stdout
            stderr = $stderr
        }
    } finally {
        $process.Dispose()
    }
}

function Protect-CicdOutput {
    [CmdletBinding()]
    param([AllowEmptyString()][string]$Text)
    if ([string]::IsNullOrEmpty($Text)) { return $Text }
    $safe = $Text
    $patterns = @(
        '(?i)(authorization\s*[:=]\s*bearer\s+)\S+',
        '(?i)((?:password|passwd|token|secret|api[_-]?key|client[_-]?secret)\s*[:=]\s*)[^\s,;]+',
        '(?i)(gh[pousr]_[A-Za-z0-9_]{20,})',
        '(?i)(github_pat_[A-Za-z0-9_]{20,})'
    )
    foreach ($pattern in $patterns) { $safe = [regex]::Replace($safe, $pattern, '$1[REDACTED]') }
    return $safe
}
