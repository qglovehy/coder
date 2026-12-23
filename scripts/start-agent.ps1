param(
    [Parameter(Mandatory = $true)]
    [string]$NodePath,
    [string]$CodexHome,
    [string]$ConfigDirectory,
    [switch]$Restart,
    [switch]$StopOnly,
    [switch]$AgentOnly
)

$ErrorActionPreference = 'Stop'

if ($ConfigDirectory) {
    $env:CODER_CONFIG_DIR = $ConfigDirectory
}

$agentWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (Test-Path -LiteralPath (Join-Path $agentWorkspace '.coder-install.lock')) { return }
$agentEntry = Join-Path $agentWorkspace 'apps\pc-agent\src\main.ts'

if (Test-Path -LiteralPath (Join-Path $agentWorkspace 'release.json') -PathType Leaf) {
    $agentEntry = Join-Path $agentWorkspace 'apps\pc-agent\app\main.mjs'
}
if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
    throw 'Node.js executable was not found. Update the Startup shortcut.'
}

if (-not $AgentOnly -and -not $StopOnly) {
    $serviceArguments = @((Join-Path $PSScriptRoot 'start-workspace-services.mjs'))

    if ($ConfigDirectory) { $serviceArguments += @('--directory', $ConfigDirectory) }
    if ($CodexHome) { $serviceArguments += @('--codex-home', $CodexHome) }
    if ($Restart) { $serviceArguments += '--restart-agent' }

    & $NodePath @serviceArguments

    if ($LASTEXITCODE -ne 0) { throw '电脑代理或网页服务启动失败，请查看私有配置目录中的 logs。' }

    return
}

$privateDirectory = & $NodePath (Join-Path $agentWorkspace 'config\local.mjs') directory

if ($LASTEXITCODE -ne 0) {
    throw 'Could not resolve the private configuration directory.'
}

$privateAnchor = & $NodePath (Join-Path $agentWorkspace 'config\local.mjs') anchor
if ($LASTEXITCODE -ne 0) { throw 'Could not resolve the private configuration anchor.' }

$logDirectory = Join-Path $privateDirectory 'logs'

New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null

# Record local-service startup phases without account credentials or process arguments.
# Message describes the current startup phase or failure.
function Write-AgentStartupLog {
    param([string]$Message)

    try {
        Add-Content -LiteralPath (Join-Path $logDirectory 'agent-startup.log') -Value ([DateTime]::UtcNow.ToString('o') + ' ' + $Message) -Encoding UTF8 -ErrorAction Stop
    }
    catch {
        Write-Warning ('Could not write the agent startup log: ' + $_.Exception.Message)
    }
}

# Disable the retired login task only when its legacy launcher is missing from Workspace.
function Disable-RetiredScreenShieldTask {
    param([string]$Workspace)

    $launcher = Join-Path $Workspace 'Screen-Shield-CodeR.vbs'
    if (Test-Path -LiteralPath $launcher -PathType Leaf) { return }

    try {
        $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
        $task = Get-ScheduledTask -TaskName ('CodeR Screen Shield ' + $sid.Value) -TaskPath '\' -ErrorAction SilentlyContinue
        if (-not $task.Settings.Enabled -or @($task.Actions).Count -ne 1 -or
            $task.Actions.WorkingDirectory -ne $Workspace -or
            $task.Actions.Execute -ne (Join-Path $env:SystemRoot 'System32\wscript.exe') -or
            $task.Actions.Arguments -ne ('"' + $launcher + '" /background')) { return }

        $owner = $task.Principal.UserId
        if ($owner -ne $sid.Value -and ([Security.Principal.NTAccount]::new($owner)).Translate([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value) {
            return
        }

        Disable-ScheduledTask -InputObject $task -ErrorAction Stop | Out-Null
        Write-AgentStartupLog 'Disabled the retired CodeR Screen Shield login task.'
    } catch {
        Write-AgentStartupLog ('Could not disable the retired CodeR Screen Shield login task: ' + $_.Exception.Message)
    }
}

if (-not $StopOnly) { Disable-RetiredScreenShieldTask -Workspace $agentWorkspace }

# Validate and restart only this workspace's limited-permission boot task, including an existing running attempt.
# Workspace is the project root; StartScript and CliHome identify the expected task action and isolated CLI.
function Restart-AgentBootTask {
    param([string]$Workspace, [string]$StartScript, [string]$CliHome)

    $bootTask = Get-ScheduledTask -TaskName 'CodeR Agent Boot' -TaskPath '\' -ErrorAction Stop
    $defaultPrivateDirectory = $env:CODER_CONFIG_DIR

    if (-not $defaultPrivateDirectory) {
        $defaultPrivateDirectory = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.coder'
    }

    $matchesCliHome = $bootTask.Actions.Arguments -like ('*-CodexHome "' + $CliHome + '"*')

    if (-not $matchesCliHome -and $bootTask.Actions.Arguments -match '-CodexHome "([^"]+)"') {
        $taskCliHome = & $NodePath (Join-Path $Workspace 'config\local.mjs') follow-path $Matches[1]
        $matchesCliHome = $LASTEXITCODE -eq 0 -and $taskCliHome -eq $CliHome
    }

    if (-not $matchesCliHome -and $CliHome -eq (Join-Path $defaultPrivateDirectory 'cli\codex')) {
        $legacyTaskHome = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.coder-agent'
        $matchesCliHome = $bootTask.Actions.Arguments -like ('*-CodexHome "' + $legacyTaskHome + '"*')
    }

    if (@($bootTask.Actions).Count -ne 1 -or $bootTask.Actions.WorkingDirectory -ne $Workspace -or $bootTask.Principal.RunLevel -ne 'Limited' -or
        $bootTask.Actions.Execute -ne (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -or
        $bootTask.Actions.Arguments -notlike ('*"' + $StartScript + '"*') -or
        -not $matchesCliHome) {
        throw 'Boot task configuration does not match this workspace isolated CLI. Reinstall the boot task.'
    }

    if ($bootTask.State -eq 'Running') {
        Stop-ScheduledTask -InputObject $bootTask -ErrorAction Stop
        $stopDeadline = [DateTime]::UtcNow.AddSeconds(10)

        while ((Get-ScheduledTask -TaskName $bootTask.TaskName -TaskPath '\' -ErrorAction Stop).State -eq 'Running') {
            if ([DateTime]::UtcNow -ge $stopDeadline) {
                throw 'The previous boot task did not stop. Agent restart was cancelled.'
            }

            Start-Sleep -Milliseconds 200
        }
    }

    Write-AgentStartupLog 'Requesting a fresh limited-permission boot task run.'

    Start-ScheduledTask -InputObject $bootTask -ErrorAction Stop
}

# Wait for the owned agent listener, allowing cold module loading after a first installation.
# AgentProcess is the verified workspace process; Port is its configured listener; TimeoutSeconds bounds readiness.
function Wait-AgentReady {
    param([object]$AgentProcess, [int]$Port, [int]$TimeoutSeconds = 120)

    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)

    do {
        $AgentProcess.Refresh()

        if ($AgentProcess.HasExited) {
            throw ('Agent exited during startup. Inspect logs in: ' + $logDirectory)
        }

        $listener = Get-NetTCPConnection -LocalPort $Port -State Listen -OwningProcess $AgentProcess.Id -ErrorAction SilentlyContinue

        if ($listener) {
            Write-Host ('PC Agent ready. PID: ' + $AgentProcess.Id) -ForegroundColor Green

            Write-AgentStartupLog ('Local PC Agent ready. PID: ' + $AgentProcess.Id)

            return
        }

        Start-Sleep -Milliseconds 400
    } while ([DateTime]::UtcNow -lt $deadline)

    throw ('Agent readiness timed out. Inspect logs in: ' + $logDirectory)
}

# Wait for a new listener and report a failed boot-task attempt immediately instead of a generic timeout.
# Port is the local listener; PreviousPid is the stopped owner; RequestedAt excludes old task results; TimeoutSeconds bounds the wait.
function Wait-AgentBootRestart {
    param([int]$Port, [int]$PreviousPid, [DateTime]$RequestedAt, [int]$TimeoutSeconds = 45)

    $restartDeadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)
    $startupLog = Join-Path $logDirectory 'agent-startup.log'

    do {
        $listeners = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)

        if ($listeners | Where-Object { $_.OwningProcess -ne $PreviousPid }) {
            Write-Host 'PC Agent restarted by the boot task with normal user permissions.' -ForegroundColor Green

            return
        }

        $task = Get-ScheduledTask -TaskName 'CodeR Agent Boot' -TaskPath '\' -ErrorAction Stop
        $information = Get-ScheduledTaskInfo -InputObject $task -ErrorAction Stop

        if ($task.State -eq 'Ready' -and $information.LastRunTime -ge $RequestedAt -and $information.LastTaskResult -ne 0 -and
            (Get-ScheduledTask -TaskName $task.TaskName -TaskPath '\' -ErrorAction Stop).State -eq 'Ready') {
            throw ('Boot task startup failed. Task result: ' + $information.LastTaskResult + '. Inspect: ' + $startupLog)
        }

        if ([DateTime]::UtcNow -ge $restartDeadline) {
            break
        }

        Start-Sleep -Milliseconds 400
    } while ($true)

    throw ('Boot task restart timed out. Task state: ' + $task.State + '; result: ' + $information.LastTaskResult + '. Inspect: ' + $startupLog)
}

if ($CodexHome) {
    $legacyHome = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.coder-agent'

    if ([string]::Equals([IO.Path]::GetFullPath($CodexHome).TrimEnd('\'), $legacyHome.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
        $CodexHome = Join-Path $privateDirectory 'cli\codex'

        New-Item -ItemType Directory -Path $CodexHome -Force | Out-Null
    }

    $CodexHome = & $NodePath (Join-Path $agentWorkspace 'config\local.mjs') follow-path $CodexHome
    if ($LASTEXITCODE -ne 0) { throw 'Could not resolve the migrated Codex home.' }

    if (-not (Test-Path -LiteralPath $CodexHome -PathType Container)) {
        throw ('Codex home was not found: ' + $CodexHome)
    }

    $env:CODER_CODEX_HOME = $CodexHome
}

if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
    throw 'Node.js executable was not found. Update the Startup shortcut.'
}

if (-not (Test-Path -LiteralPath (Join-Path $agentWorkspace 'node_modules\tsx') -PathType Container)) {
    throw 'Project dependencies were not found. Run npm install in the project.'
}

$configurationText = & $NodePath --import ([Uri](Join-Path $agentWorkspace 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri (Join-Path $PSScriptRoot 'account-shortcut-config.mjs') $agentWorkspace

if ($LASTEXITCODE -ne 0) {
    throw 'Could not read the isolated CLI configuration.'
}

$configuration = $configurationText | ConvertFrom-Json
$env:CODER_CODEX_HOME = $configuration.codexHome
$env:CODEX_BIN = $configuration.codex
$occupiedPort = @(Get-NetTCPConnection -LocalPort $configuration.port -State Listen -ErrorAction SilentlyContinue)

if ($Restart -and $occupiedPort.Count -gt 0) {
    $portOwner = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $occupiedPort[0].OwningProcess)

    if ($portOwner -and -not $portOwner.CommandLine) {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = New-Object Security.Principal.WindowsPrincipal($identity)

        if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
            # An S4U agent may run in session 0; inspect it with elevation before stopping it.
            $restartArguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -NodePath "{1}" -CodexHome "{2}" -Restart -StopOnly' -f $PSCommandPath, $NodePath, $configuration.codexHome
            $restartArguments += ' -ConfigDirectory "' + $privateAnchor + '"'
            $requestedAt = [DateTime]::Now.AddSeconds(-1)
            $restarter = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList $restartArguments -Verb RunAs -WindowStyle Hidden -WorkingDirectory $agentWorkspace -PassThru

            $restarter.WaitForExit()

            if ($restarter.ExitCode -ne 0) {
                throw 'Elevated agent restart failed. Check the administrator confirmation and agent logs.'
            }

            Wait-AgentBootRestart -Port $configuration.port -PreviousPid $portOwner.ProcessId -RequestedAt $requestedAt

            return
        }
    }
}

# Identify only this workspace's entry point, never other Node or Codex sessions.
function Get-WorkspaceAgents {
    $escapedEntry = [regex]::Escape($agentEntry).Replace('\\', '[\\/]')

    return @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
        Where-Object { $_.CommandLine -and $_.CommandLine -match ('(?:^|["\s])' + $escapedEntry + '(?:["\s]|$)') })
}

$hashProvider = [Security.Cryptography.SHA256]::Create()
$workspaceHash = [BitConverter]::ToString($hashProvider.ComputeHash([Text.Encoding]::UTF8.GetBytes($agentWorkspace.ToLowerInvariant()))).Replace('-', '')

$hashProvider.Dispose()
# Share the startup lock between the boot task and interactive logon sessions.
$agentMutex = New-Object Threading.Mutex($false, ('Global\CodeRAgent-' + $workspaceHash))
$lockHeld = $false

try {
    try {
        $lockHeld = $agentMutex.WaitOne(45000)
    }
    catch [Threading.AbandonedMutexException] {
        $lockHeld = $true
    }

    if (-not $lockHeld) {
        throw 'Another agent start or restart is still running. Try again later.'
    }

    $runningAgents = @(Get-WorkspaceAgents)

    if ($runningAgents.Count -gt 0 -and -not $Restart) {
        Wait-AgentReady -AgentProcess (Get-Process -Id $runningAgents[0].ProcessId -ErrorAction Stop) -Port $configuration.port

        return
    }

    foreach ($agent in $runningAgents) {
        # Recheck creation time and command line before stopping a process tree.
        $currentAgent = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $agent.ProcessId)

        if ($currentAgent -and $currentAgent.CreationDate -eq $agent.CreationDate -and $currentAgent.CommandLine -eq $agent.CommandLine) {
            & "$env:SystemRoot\System32\taskkill.exe" /PID $agent.ProcessId /T /F | Out-Null

            if ($LASTEXITCODE -ne 0 -and (Get-Process -Id $agent.ProcessId -ErrorAction SilentlyContinue)) {
                throw 'Could not stop this workspace agent. Restart was cancelled.'
            }
        }
    }

    $portDeadline = [DateTime]::UtcNow.AddSeconds(10)

    do {
        $occupiedPort = @(Get-NetTCPConnection -LocalPort $configuration.port -State Listen -ErrorAction SilentlyContinue)

        if ($occupiedPort.Count -eq 0) {
            break
        }

        if ($runningAgents.Count -eq 0) {
            throw ('Agent port is already occupied by PID ' + $occupiedPort[0].OwningProcess + '. This process could not be verified as this workspace agent; it was not stopped.')
        }

        Start-Sleep -Milliseconds 400
    } while ([DateTime]::UtcNow -lt $portDeadline)

    if ($occupiedPort.Count -gt 0) {
        throw ('Agent port is still occupied: ' + $configuration.port)
    }

    if ($StopOnly) {
        Restart-AgentBootTask -Workspace $agentWorkspace -StartScript $PSCommandPath -CliHome $configuration.codexHome

        return
    }

    $logId = [Guid]::NewGuid().ToString('N')

    Write-AgentStartupLog ('Launching local PC Agent. Log prefix: ' + $logId)
    $agentProcess = Start-Process -FilePath $NodePath `
        -ArgumentList ('--import tsx "{0}"' -f $agentEntry) `
        -WorkingDirectory $agentWorkspace `
        -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $logDirectory ($logId + '.out.log')) `
        -RedirectStandardError (Join-Path $logDirectory ($logId + '.err.log')) `
        -PassThru

    # A boot task must also report startup failures so Task Scheduler can retry.
    if ($agentProcess) {
        Wait-AgentReady -AgentProcess $agentProcess -Port $configuration.port

        return
    }
}
catch {
    Write-AgentStartupLog ('Agent startup failed: ' + $_.Exception.Message)

    throw
}
finally {
    if ($lockHeld) {
        $agentMutex.ReleaseMutex()
    }

    $agentMutex.Dispose()
}
