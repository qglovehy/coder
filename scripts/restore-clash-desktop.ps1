param(
    [Parameter(Mandatory = $true)]
    [string]$NodePath,
    [Parameter(Mandatory = $true)]
    [string]$UserSid
)

$ErrorActionPreference = 'Stop'
$agentWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$privateDirectory = & $NodePath (Join-Path $agentWorkspace 'config\local.mjs') directory

if ($LASTEXITCODE -ne 0) {
    throw 'Could not resolve the private configuration directory.'
}

$logDirectory = Join-Path $privateDirectory 'logs'

New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null

# Log the desktop handoff without dumping process arguments or account credentials.
function Write-ClashHandoffLog {
    param([string]$Message)

    $line = [DateTime]::UtcNow.ToString('o') + ' ' + $Message

    Add-Content -LiteralPath (Join-Path $logDirectory 'vpn-startup.log') -Value $line -Encoding UTF8
}

$configurationText = & $NodePath --import ([Uri](Join-Path $agentWorkspace 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri (Join-Path $PSScriptRoot 'account-shortcut-config.mjs') $agentWorkspace

if ($LASTEXITCODE -ne 0) {
    throw 'Could not read the Clash handoff configuration.'
}

$configuration = $configurationText | ConvertFrom-Json

if (-not $configuration.vpn.enabled) {
    return
}

$clashPath = [IO.Path]::GetFullPath($configuration.vpn.clashPath)
$desktopTask = Get-ScheduledTask -TaskName 'CodeR Clash Desktop' -ErrorAction Stop
$desktopLauncher = Join-Path $PSScriptRoot 'start-clash-desktop.vbs'
$desktopHost = Join-Path $env:SystemRoot 'System32\wscript.exe'

if ($desktopTask.Actions.WorkingDirectory -ne $agentWorkspace -or
    $desktopTask.Actions.Execute -ne $desktopHost -or
    $desktopTask.Actions.Arguments -notlike ('*"' + $desktopLauncher + '"*') -or
    $desktopTask.Principal.RunLevel -ne 'Limited' -or $desktopTask.Principal.LogonType -ne 'Interactive') {
    throw 'Clash desktop task does not match this workspace or interactive user permissions.'
}

$hashProvider = [Security.Cryptography.SHA256]::Create()
$workspaceHash = [BitConverter]::ToString($hashProvider.ComputeHash([Text.Encoding]::UTF8.GetBytes($agentWorkspace.ToLowerInvariant()))).Replace('-', '')

$hashProvider.Dispose()

# Reuse the agent startup mutex so a boot retry cannot relaunch Clash during handoff.
$agentMutex = New-Object Threading.Mutex($false, ('Global\CodeRAgent-' + $workspaceHash))
$lockHeld = $false
$backgroundStopped = $false

try {
    try {
        $lockHeld = $agentMutex.WaitOne(45000)
    }
    catch [Threading.AbandonedMutexException] {
        $lockHeld = $true
    }

    if (-not $lockHeld) {
        throw 'The agent startup lock is busy. Clash desktop handoff was cancelled.'
    }

    $backgroundProcesses = @(Get-CimInstance Win32_Process -Filter "Name = 'Clash for Windows.exe'" |
        Where-Object { $_.SessionId -eq 0 -and $_.ExecutablePath -and [IO.Path]::GetFullPath($_.ExecutablePath) -eq $clashPath })
    $backgroundIds = @($backgroundProcesses.ProcessId)
    $roots = @($backgroundProcesses | Where-Object { $backgroundIds -notcontains $_.ParentProcessId })

    foreach ($process in $roots) {
        $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid

        if ($owner.ReturnValue -ne 0 -or $owner.Sid -ne $UserSid) {
            throw 'The background Clash process belongs to another Windows user; it was not stopped.'
        }

        $current = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $process.ProcessId)

        if ($current -and $current.CreationDate -eq $process.CreationDate -and
            $current.SessionId -eq 0 -and $current.ExecutablePath -eq $process.ExecutablePath) {
            Write-ClashHandoffLog ('Stopping verified background Clash process ' + $process.ProcessId + ' for desktop handoff.')

            & "$env:SystemRoot\System32\taskkill.exe" /PID $process.ProcessId /T /F | Out-Null

            if ($LASTEXITCODE -ne 0 -and (Get-Process -Id $process.ProcessId -ErrorAction SilentlyContinue)) {
                throw 'The background Clash process could not be stopped.'
            }

            $backgroundStopped = $true
        }
    }

    $requestedAt = [DateTime]::Now.AddSeconds(-1)

    Start-ScheduledTask -TaskName $desktopTask.TaskName

    $deadline = [DateTime]::UtcNow.AddSeconds(60)

    do {
        $task = Get-ScheduledTask -TaskName $desktopTask.TaskName
        $information = Get-ScheduledTaskInfo -TaskName $desktopTask.TaskName

        if ($task.State -eq 'Ready' -and $information.LastRunTime -ge $requestedAt) {
            if ($information.LastTaskResult -ne 0) {
                throw ('Clash desktop startup failed. Task result: ' + $information.LastTaskResult)
            }

            $desktopProcesses = @(Get-CimInstance Win32_Process -Filter "Name = 'Clash for Windows.exe'" |
                Where-Object { $_.SessionId -gt 0 -and $_.ExecutablePath -and [IO.Path]::GetFullPath($_.ExecutablePath) -eq $clashPath })
            $userDesktopProcesses = @($desktopProcesses | Where-Object {
                $desktopOwner = Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid

                return $desktopOwner.ReturnValue -eq 0 -and $desktopOwner.Sid -eq $UserSid
            })

            if ($userDesktopProcesses.Count -eq 0) {
                throw 'The desktop task completed but no Clash process was found in the user desktop session.'
            }

            Write-ClashHandoffLog 'Clash desktop handoff completed using ordinary interactive user permissions.'

            return
        }

        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $deadline)

    throw 'Clash desktop handoff timed out. Inspect vpn-startup.log.'
}
catch {
    Write-ClashHandoffLog ('Clash desktop handoff failed: ' + $_.Exception.Message)

    if ($backgroundStopped) {
        $bootTask = Get-ScheduledTask -TaskName 'CodeR Agent Boot' -ErrorAction SilentlyContinue

        if ($bootTask -and $bootTask.Actions.WorkingDirectory -eq $agentWorkspace) {
            Write-ClashHandoffLog 'Requesting boot-task proxy recovery after a failed desktop handoff.'

            Start-ScheduledTask -TaskName $bootTask.TaskName
        }
    }

    throw
}
finally {
    if ($lockHeld) {
        $agentMutex.ReleaseMutex()
    }

    $agentMutex.Dispose()
}
