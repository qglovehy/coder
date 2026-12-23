param(
    [string]$NodePath = (Get-Command node.exe -ErrorAction Stop).Source,
    [string]$ChromePath,
    [switch]$NoBrowser,
    [switch]$NoPause,
    [switch]$Stop
)

$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent $PSScriptRoot
$agentDirectory = Join-Path $workspace 'apps\pc-agent'
$agentEntry = Join-Path $agentDirectory 'src\main.ts'
$agentPort = 8788
$webScript = Join-Path $PSScriptRoot 'start-mobile-chrome.ps1'
$connectionHelper = Join-Path $PSScriptRoot 'first-start-config.mjs'

# Clear inherited provider identity and credentials before loading the debug profile.
foreach ($name in @(
    'AGENT_TOKEN',
    'AGENT_MANAGED_CHILD',
    'CODER_API_CONNECTION_ID',
    'CODER_API_MODEL',
    'CODER_API_PARENT_PORT',
    'CODER_API_PORT',
    'CODER_CODEX_PROFILE'
)) {
    [Environment]::SetEnvironmentVariable($name, $null, 'Process')
}

$env:CODER_CONFIG_DIR = Join-Path $env:LOCALAPPDATA 'CodeR-Source-Debug'
$env:CODER_CODEX_HOME = Join-Path $env:CODER_CONFIG_DIR 'cli\codex'
$env:AGENT_PORT = [string]$agentPort
$env:AGENT_MANAGED_CLIS = '0'
$env:CODER_HISTORY_SYNC_SECONDS = '0'
$env:CODER_HIDE_AGENT_TOKEN = '1'
$logDirectory = Join-Path $env:CODER_CONFIG_DIR 'logs'
$recordPath = Join-Path $logDirectory 'source-debug-agent.json'

# A recorded PID and creation time can identify this workspace's agent across Windows sessions.
function Test-RecordedDebugAgent {
    param([object]$Process)

    if ($Process.Name -ne 'node.exe' -or -not $Process.CreationDate) { return $false }
    try {
        $record = Get-Content -LiteralPath $recordPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $started = [DateTimeOffset]::Parse($record.startedUtc, [Globalization.CultureInfo]::InvariantCulture)
        $difference = $started.UtcDateTime - $Process.CreationDate.ToUniversalTime()
        return $record.pid -eq $Process.ProcessId -and $record.entry -eq $agentEntry -and [Math]::Abs($difference.Ticks) -lt 10
    } catch {
        return $false
    }
}

$exitCode = 0
$agentStarted = $null
$agentMutex = New-Object Threading.Mutex($false, 'Local\CodeRSourceDebug-8788')
$agentLockHeld = $false
try {
    try { $agentLockHeld = $agentMutex.WaitOne(120000) } catch [Threading.AbandonedMutexException] { $agentLockHeld = $true }
    if (-not $agentLockHeld) { throw '另一个本地调试窗口正在启动，请稍后重试。' }

    $listeners = @(Get-NetTCPConnection -LocalPort $agentPort -State Listen -ErrorAction SilentlyContinue)
    $agentProcess = $null

    if ($listeners.Count) {
        $ownerId = $listeners[0].OwningProcess
        $owner = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $ownerId)
        $entryArgument = '^\s*(?:"[^"]+"|\S+)\s+--import\s+tsx\s+(?:"' + [regex]::Escape($agentEntry) + '"|' + [regex]::Escape($agentEntry) + ')(?:\s|$)'

        $matchesEntry = $owner.Name -eq 'node.exe' -and $owner.CommandLine -match $entryArgument
        $matchesRecord = -not $matchesEntry -and (Test-RecordedDebugAgent $owner)
        if (-not $matchesEntry -and -not $matchesRecord) {
            throw "本地调试端口 $agentPort 已被进程 $ownerId 占用，无法确认调试代理身份。"
        }

        $agentProcess = Get-Process -Id $ownerId -ErrorAction Stop
        $verified = & $NodePath $connectionHelper running-agent
        if ($LASTEXITCODE -ne 0 -or -not ($verified | ConvertFrom-Json).running) { throw '无法验证本地调试代理。' }

        $currentOwners = @(Get-NetTCPConnection -LocalPort $agentPort -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
        if ($currentOwners.Count -ne 1 -or $currentOwners[0] -ne $ownerId -or $agentProcess.HasExited) {
            throw '本地调试端口的进程发生变化，请重新打开快捷方式。'
        }

        # Stop the verified agent and the CLI processes it started before replacing it.
        & "$env:SystemRoot\System32\taskkill.exe" /PID $ownerId /T /F | Out-Null
        if (-not $agentProcess.WaitForExit(5000)) { throw '上一轮调试代理未停止。' }
        if (Get-NetTCPConnection -LocalPort $agentPort -State Listen -ErrorAction SilentlyContinue) {
            throw '上一轮调试代理已退出，但调试端口仍被占用。'
        }
    }

    $webArguments = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $webScript, '-NodePath', $NodePath, '-NoPause')

    if ($ChromePath) { $webArguments += @('-ChromePath', $ChromePath) }
    if ($NoBrowser) { $webArguments += '-NoBrowser' }
    if ($Stop) {
        $webArguments += @('-Stop', '-AllowRecordedStop')
    } else {
        [void][IO.Directory]::CreateDirectory($logDirectory)
        $agentStarted = Start-Process -FilePath $NodePath -ArgumentList @('--import', 'tsx', ('"' + $agentEntry + '"')) -WorkingDirectory $agentDirectory -WindowStyle Hidden -RedirectStandardError (Join-Path $logDirectory 'source-debug-agent-error.log') -PassThru
        $record = @{ pid = $agentStarted.Id; startedUtc = $agentStarted.StartTime.ToUniversalTime().ToString('o'); entry = $agentEntry }
        $temporaryRecord = $recordPath + '.' + $PID + '.next'
        [IO.File]::WriteAllText($temporaryRecord, ($record | ConvertTo-Json -Compress))
        Move-Item -LiteralPath $temporaryRecord -Destination $recordPath -Force
        $webArguments += @('-Restart', '-ConnectLocalAgent')
    }

    & powershell.exe @webArguments
    if ($LASTEXITCODE -ne 0) {
        throw '本地调试启动或停止失败，请查看上方错误。'
    }
}
catch {
    if ($agentStarted -and -not $agentStarted.HasExited) {
        Stop-Process -InputObject $agentStarted -ErrorAction SilentlyContinue
    }
    Write-Host $_.Exception.Message -ForegroundColor Red
    $exitCode = 1
}
finally {
    if ($agentLockHeld) { $agentMutex.ReleaseMutex() }
    $agentMutex.Dispose()
}

if ($exitCode -ne 0 -and -not $NoPause) {
    [void](Read-Host 'Press Enter to close')
}
exit $exitCode
