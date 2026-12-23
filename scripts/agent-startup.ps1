param(
    [ValidateSet('status', 'enable', 'disable', 'start')]
    [string]$Action = 'status',
    [Parameter(Mandatory = $true)]
    [string]$NodePath,
    [Parameter(Mandatory = $true)]
    [string]$CodexHome,
    [Parameter(Mandatory = $true)]
    [string]$ConfigDirectory
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$agentWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$startScript = Join-Path $PSScriptRoot 'start-agent.ps1'
$taskName = 'CodeR Agent Boot'
$startupDirectory = [Environment]::GetFolderPath('Startup')
$startupLink = Join-Path $startupDirectory 'CodeR Agent.lnk'
$powershellPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$resumeSubscription = "<QueryList><Query Id='0' Path='System'><Select Path='System'>*[System[(Provider[@Name='Microsoft-Windows-Kernel-Boot'] and EventID=27) or (Provider[@Name='Microsoft-Windows-Power-Troubleshooter'] and EventID=1)]]</Select></Query></QueryList>"

# Run the verified boot task and wait for its actual result, rather than starting a desktop substitute.
# Task is the owned scheduled task; TimeoutSeconds bounds scheduler startup and service readiness.
function Start-AgentBootCheck {
    param([object]$Task, [int]$TimeoutSeconds = 185)

    $previous = Get-ScheduledTaskInfo -InputObject $Task -ErrorAction Stop
    $wasRunning = $Task.State -eq 'Running'
    $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSeconds)

    if (-not $wasRunning) {
        Start-ScheduledTask -InputObject $Task -ErrorAction Stop
    }

    do {
        $current = Get-ScheduledTask -TaskName $Task.TaskName -TaskPath '\' -ErrorAction Stop
        $information = Get-ScheduledTaskInfo -InputObject $current -ErrorAction Stop
        $attempted = $wasRunning -or $information.LastRunTime -gt $previous.LastRunTime

        if ($attempted -and $current.State -ne 'Running' -and $information.LastTaskResult -ne 267009) {
            if ($information.LastTaskResult -ne 0) {
                throw ('开机任务启动失败，结果代码：' + $information.LastTaskResult + '。请检查私有配置目录中的 logs/workspace-startup.log。')
            }

            return
        }

        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)

    throw '开机任务未在规定时间内完成，不能确认登录前启动成功，请检查任务计划程序及启动日志。'
}

# Read only this workspace's boot task and legacy login shortcut; refuse conflicting entries.
function Read-AgentStartup {
    $script:bootTask = Get-ScheduledTask -TaskPath '\' -ErrorAction Stop | Where-Object { $_.TaskName -eq $taskName }

    if ($script:bootTask -and (@($script:bootTask.Actions).Count -ne 1 -or
        $script:bootTask.Actions.WorkingDirectory -ne $agentWorkspace -or
        $script:bootTask.Actions.Execute -ne $powershellPath -or
        -not $script:bootTask.Actions.Arguments.Contains('"' + $startScript + '"'))) {
        throw '同名开机任务属于其他项目，不能从当前代理修改。'
    }

    if ($script:bootTask) {
        $taskUser = $script:bootTask.Principal.UserId
        $currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value

        if ($taskUser -ne $currentSid) {
            $account = New-Object Security.Principal.NTAccount($taskUser)
            $taskSid = $account.Translate([Security.Principal.SecurityIdentifier]).Value

            if ($taskSid -ne $currentSid) {
                throw '开机任务属于其他 Windows 用户，请使用原用户修改。'
            }
        }
    }

    $script:loginShortcut = $null

    if (Test-Path -LiteralPath $startupLink -PathType Leaf) {
        $shell = New-Object -ComObject WScript.Shell
        $script:loginShortcut = $shell.CreateShortcut($startupLink)

        if ($script:loginShortcut.WorkingDirectory -ne $agentWorkspace -or
            $script:loginShortcut.TargetPath -ne $powershellPath -or
            -not $script:loginShortcut.Arguments.Contains('"' + $startScript + '"')) {
            throw '同名登录启动项属于其他项目，不能从当前代理修改。'
        }
    }

    $matchesCliHome = $script:bootTask -and $script:bootTask.Actions.Arguments.Contains('-CodexHome "' + $CodexHome + '"')
    if (-not $matchesCliHome -and $script:bootTask.Actions.Arguments -match '-CodexHome "([^"]+)"' -and
        (Test-Path -LiteralPath ($ConfigDirectory + '.location.json') -PathType Leaf)) {
        $env:CODER_CONFIG_DIR = $ConfigDirectory
        $taskCliHome = & $NodePath (Join-Path $agentWorkspace 'config\local.mjs') follow-path $Matches[1]
        $matchesCliHome = $LASTEXITCODE -eq 0 -and $taskCliHome -eq $CodexHome
    }

    $script:bootReady = $script:bootTask -and
        $script:bootTask.Actions.Arguments.Contains('-NodePath "' + $NodePath + '"') -and
        $matchesCliHome -and
        $script:bootTask.Actions.Arguments.Contains('-ConfigDirectory "' + $ConfigDirectory + '"') -and
        $script:bootTask.Principal.LogonType -eq 'S4U' -and
        $script:bootTask.Principal.RunLevel -eq 'Limited' -and
        @($script:bootTask.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' -and $_.Enabled }).Count -gt 0
    $script:bootNeedsUpdate = $script:bootReady -and (
        @($script:bootTask.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskBootTrigger' -and $_.Enabled -and $_.Delay -notin @($null, '', 'PT0S', 'PT3S') }).Count -gt 0 -or
        @($script:bootTask.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskEventTrigger' -and $_.Enabled -and $_.Id -eq 'CodeRBootResume' -and $_.Subscription -eq $resumeSubscription -and $_.Delay -in @($null, '', 'PT0S', 'PT3S') }).Count -eq 0
    )

    return @{
        supported = $true
        enabled = [bool]($script:bootReady -and $script:bootTask.Settings.Enabled)
        busy = $false
        mode = $(if ($script:loginShortcut -and -not $script:bootReady) { 'login' } else { 'boot' })
        message = '开启后立即启动代理和网页，开机自动运行，无需解锁。'
        error = $(if ($script:bootNeedsUpdate) { '开机任务需要更新，请重试启动服务，以支持 Windows 快速启动。' } else { '' })
    }
}

$state = Read-AgentStartup

if ($Action -eq 'start') {
    if (-not $state.enabled) {
        throw '开机任务尚未正确启用，请重新开启自启动。'
    }

    Start-AgentBootCheck -Task $bootTask

    $state | ConvertTo-Json -Compress

    return
}

if ($Action -ne 'status') {
    if ($Action -eq 'enable' -and (-not $bootReady -or $bootNeedsUpdate)) {
        if ((Get-Process -Id $PID).SessionId -eq 0) {
            throw '请在电脑登录后的桌面配置开机启动，以便确认管理员提示。'
        }

        & (Join-Path $PSScriptRoot 'install-agent-boot-task.ps1') -NodePath $NodePath -CodexHome $CodexHome -ConfigDirectory $ConfigDirectory -NoStart | Out-Null
        $state = Read-AgentStartup

        if (-not $state.enabled) {
            throw '开机启动任务未生效，请检查电脑上的管理员提示与任务计划程序。'
        }

        if ($loginShortcut) {
            Remove-Item -LiteralPath $startupLink -Force -ErrorAction Stop
        }

        Read-AgentStartup | ConvertTo-Json -Compress

        return
    }

    if ($bootTask -and [bool]$bootTask.Settings.Enabled -ne ($Action -eq 'enable')) {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
        $principal = New-Object Security.Principal.WindowsPrincipal($identity)

        if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
            if ((Get-Process -Id $PID).SessionId -eq 0) {
                throw '后台会话不能显示管理员确认，请在电脑桌面启动代理后修改开机任务。'
            }

            $arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -Action {1} -NodePath "{2}" -CodexHome "{3}" -ConfigDirectory "{4}"' -f $PSCommandPath, $Action, $NodePath, $CodexHome, $ConfigDirectory
            $elevated = Start-Process -FilePath $powershellPath -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -PassThru

            $elevated.WaitForExit()

            if ($elevated.ExitCode -ne 0) {
                throw '管理员操作未完成，自启动设置未确认。'
            }

            Read-AgentStartup | ConvertTo-Json -Compress

            return
        }
    }

    if ($Action -eq 'enable') {
        if ($bootTask) {
            Enable-ScheduledTask -InputObject $bootTask -ErrorAction Stop | Out-Null
        }

        if ($loginShortcut) {
            Remove-Item -LiteralPath $startupLink -Force -ErrorAction Stop
        }
    } else {
        if ($bootTask -and $bootTask.Settings.Enabled) {
            Disable-ScheduledTask -InputObject $bootTask -ErrorAction Stop | Out-Null
        }

        if ($loginShortcut) {
            Remove-Item -LiteralPath $startupLink -Force -ErrorAction Stop
        }
    }

    $state = Read-AgentStartup
}

$state | ConvertTo-Json -Compress
