param(
    [Parameter(Mandatory = $true)]
    [string]$NodePath,
    [string]$UserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value,
    [string]$CodexHome,
    [string]$ConfigDirectory,
    [switch]$NoStart
)

$ErrorActionPreference = 'Stop'

if ($ConfigDirectory) {
    $env:CODER_CONFIG_DIR = $ConfigDirectory
}
$agentWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$startScript = Join-Path $PSScriptRoot 'start-agent.ps1'
$powershellPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$taskName = 'CodeR Agent Boot'
$resumeSubscription = "<QueryList><Query Id='0' Path='System'><Select Path='System'>*[System[(Provider[@Name='Microsoft-Windows-Kernel-Boot'] and EventID=27) or (Provider[@Name='Microsoft-Windows-Power-Troubleshooter'] and EventID=1)]]</Select></Query></QueryList>"

foreach ($requiredFile in @($NodePath, $startScript)) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        throw ('Required file was not found: ' + $requiredFile)
    }
}

if (-not $CodexHome) {
    $loginConfiguration = & $NodePath --import ([Uri](Join-Path $agentWorkspace 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri (Join-Path $PSScriptRoot 'account-shortcut-config.mjs') $agentWorkspace

    if ($LASTEXITCODE -ne 0) {
        throw 'Could not read the existing agent Codex configuration.'
    }

    $CodexHome = ($loginConfiguration | ConvertFrom-Json).codexHome
}

$desktopConfigurationText = & $NodePath --import ([Uri](Join-Path $agentWorkspace 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri (Join-Path $PSScriptRoot 'account-shortcut-config.mjs') $agentWorkspace

if ($LASTEXITCODE -ne 0) {
    throw 'Could not read the agent installation directory.'
}

$desktopConfiguration = $desktopConfigurationText | ConvertFrom-Json
$ConfigDirectory = if ($desktopConfiguration.privateAnchor) { $desktopConfiguration.privateAnchor } else { $desktopConfiguration.privateDirectory }

# Refuse another workspace's or user's task even when it is disabled.
$existingTask = Get-ScheduledTask -TaskPath '\' -ErrorAction Stop | Where-Object { $_.TaskName -eq $taskName }

if ($existingTask) {
    $existingUser = $existingTask.Principal.UserId

    if ($existingUser -ne $UserSid) {
        $account = New-Object Security.Principal.NTAccount($existingUser)
        $existingUser = $account.Translate([Security.Principal.SecurityIdentifier]).Value
    }

    if (@($existingTask.Actions).Count -ne 1 -or $existingTask.Actions.WorkingDirectory -ne $agentWorkspace -or
        $existingTask.Actions.Execute -ne $powershellPath -or
        -not $existingTask.Actions.Arguments.Contains('"' + $startScript + '"') -or $existingUser -ne $UserSid) {
        throw 'The existing boot task belongs to another workspace or Windows user.'
    }
}

if (-not (Test-Path -LiteralPath $CodexHome -PathType Container)) {
    throw ('Codex home was not found: ' + $CodexHome)
}

if (-not (Test-Path -LiteralPath (Join-Path $agentWorkspace 'node_modules\tsx') -PathType Container)) {
    throw 'Project dependencies were not found. Run npm install in the project.'
}

$taskIdentity = [Security.Principal.WindowsIdentity]::GetCurrent()
$taskPrincipal = New-Object Security.Principal.WindowsPrincipal($taskIdentity)

if (-not $taskPrincipal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    # Preserve the original user and Codex home if UAC uses another administrator.
    $installArguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -NodePath "{1}" -UserSid "{2}" -CodexHome "{3}" -ConfigDirectory "{4}"' -f $PSCommandPath, $NodePath, $UserSid, $CodexHome, $ConfigDirectory

    if ($NoStart) {
        $installArguments += ' -NoStart'
    }
    $installer = Start-Process -FilePath $powershellPath -ArgumentList $installArguments -Verb RunAs -WindowStyle Hidden -PassThru

    $installer.WaitForExit()

    if ($installer.ExitCode -ne 0) {
        throw 'Boot task installation failed. Check the administrator confirmation and Task Scheduler.'
    }

    return
}

& (Join-Path $PSScriptRoot 'install-desktop-action.ps1') -UserSid $UserSid -ConfigDirectory $ConfigDirectory

$action = New-ScheduledTaskAction -Execute $powershellPath `
    -Argument ('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -NodePath "{1}" -CodexHome "{2}" -ConfigDirectory "{3}"' -f $startScript, $NodePath, $CodexHome, $ConfigDirectory) `
    -WorkingDirectory $agentWorkspace
$trigger = New-ScheduledTaskTrigger -AtStartup
$trigger.Delay = 'PT3S'
# Hybrid shutdown can resume the kernel without firing the ordinary boot trigger.
$eventClass = Get-CimClass -Namespace 'Root/Microsoft/Windows/TaskScheduler' -ClassName 'MSFT_TaskEventTrigger'
$resumeTrigger = New-CimInstance -CimClass $eventClass -ClientOnly -Property @{
    Id = 'CodeRBootResume'
    Enabled = $true
    Delay = 'PT3S'
    Subscription = $resumeSubscription
}
$principal = New-ScheduledTaskPrincipal -UserId $UserSid -LogonType S4U -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 3) -MultipleInstances IgnoreNew `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($trigger, $resumeTrigger) -Principal $principal -Settings $settings `
    -Description 'Start this workspace PC Agent at boot under its existing user without an interactive desktop or stored Windows password.' -Force | Out-Null

if (-not $NoStart) {
    Start-ScheduledTask -TaskName $taskName

}

# Remove only the temporary probe task belonging to this workspace.
$probeTask = Get-ScheduledTask -TaskName 'CodeR Agent Boot Probe' -ErrorAction SilentlyContinue

if ($probeTask -and $probeTask.Actions.WorkingDirectory -eq $agentWorkspace -and $probeTask.Actions.Arguments -like ('*' + (Join-Path $agentWorkspace 'apps\pc-agent\dist\boot-probe.ts') + '*')) {
    Unregister-ScheduledTask -TaskName $probeTask.TaskName -Confirm:$false
}

Write-Output ('Installed: ' + $taskName)
