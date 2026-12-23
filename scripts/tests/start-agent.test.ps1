$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot '..\start-agent.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$parseErrors)

if ($parseErrors.Count -gt 0) {
    throw ($parseErrors | Out-String)
}

# Load only the startup helpers; no real process or task is modified.
foreach ($functionName in @('Restart-AgentBootTask', 'Wait-AgentBootRestart', 'Disable-RetiredScreenShieldTask')) {
    $functionAst = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $functionName }, $true)
    $sourceDirectory = [IO.Path]::GetFullPath((Split-Path -Parent $scriptPath)).Replace("'", "''")
    $functionText = $functionAst.Extent.Text.Replace('$PSScriptRoot', ("'" + $sourceDirectory + "'"))

    . ([scriptblock]::Create($functionText))
}

# Assert Condition and report Message without running any real service operation.
function Assert-AgentCheck {
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) {
        throw $Message
    }
}

# Run Action and verify that its failure contains the expected diagnostic Message.
function Assert-AgentFailure {
    param([scriptblock]$Action, [string]$Message)

    try {
        & $Action
    }
    catch {
        Assert-AgentCheck ($_.Exception.Message.Contains($Message)) ('Unexpected failure: ' + $_.Exception.Message)

        return
    }

    throw ('Expected failure was not reported: ' + $Message)
}

$agentWorkspace = 'D:\Fixture\PC Agent'
$logDirectory = Join-Path $agentWorkspace 'logs'
$script:logs = @()

# Capture Message instead of writing a real startup log.
function Write-AgentStartupLog {
    param([string]$Message)

    $script:logs += $Message
}

$script:task = [pscustomobject]@{
    TaskName = 'CodeR Agent Boot'
    State = 'Running'
    Actions = @([pscustomobject]@{
        WorkingDirectory = $agentWorkspace
        Execute = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        Arguments = '-File "D:\Fixture\PC Agent\start-agent.ps1" -CodexHome "D:\Fixture\Cli"'
    })
    Principal = [pscustomobject]@{ RunLevel = 'Limited' }
}
$script:stops = 0
$script:starts = 0
$script:sleeps = 0

# Return only the fixture task; TaskName and TaskPath mirror the ScheduledTasks cmdlet arguments.
function Get-ScheduledTask {
    [CmdletBinding()]
    param([string]$TaskName, [string]$TaskPath)

    Assert-AgentCheck ($TaskName -eq $script:task.TaskName -and $TaskPath -eq '\') 'Restart must target the exact root task.'

    return $script:task
}

# Stop only fixture InputObject and make the simulated task ready for a fresh run.
function Stop-ScheduledTask {
    [CmdletBinding()]
    param([object]$InputObject)

    Assert-AgentCheck ($InputObject -eq $script:task) 'Only the verified task may be stopped.'
    $script:stops++
    $script:task.State = 'Ready'
}

# Record a fresh run of verified InputObject without starting a Windows task.
function Start-ScheduledTask {
    [CmdletBinding()]
    param([object]$InputObject)

    Assert-AgentCheck ($InputObject -eq $script:task) 'Only the verified task may be started.'
    $script:starts++
}

# Count requested Milliseconds instead of sleeping; tests finish immediately.
function Start-Sleep {
    param([int]$Milliseconds)

    $script:sleeps++
}

Restart-AgentBootTask -Workspace $agentWorkspace -StartScript 'D:\Fixture\PC Agent\start-agent.ps1' -CliHome 'D:\Fixture\Cli'

Assert-AgentCheck ($script:stops -eq 1 -and $script:starts -eq 1) 'A running IgnoreNew task must be stopped before requesting a new run.'

Restart-AgentBootTask -Workspace $agentWorkspace -StartScript 'D:\Fixture\PC Agent\start-agent.ps1' -CliHome 'D:\Fixture\Cli'

Assert-AgentCheck ($script:stops -eq 1 -and $script:starts -eq 2) 'A ready task must start without a redundant stop.'
$script:task.Actions[0].WorkingDirectory = 'D:\Another Project'

Assert-AgentFailure { Restart-AgentBootTask -Workspace $agentWorkspace -StartScript 'D:\Fixture\PC Agent\start-agent.ps1' -CliHome 'D:\Fixture\Cli' } 'configuration does not match'

Assert-AgentCheck ($script:stops -eq 1 -and $script:starts -eq 2) 'A mismatched task must not be modified.'
$script:task.Actions[0].WorkingDirectory = $agentWorkspace
$requestedAt = [DateTime]::Now
$script:task.State = 'Running'
$script:taskInfo = [pscustomobject]@{ LastRunTime = $requestedAt; LastTaskResult = 267009 }
$script:probe = 0
$script:listenerMode = 'new-after-old'

# Return fixture listeners for LocalPort and State; ErrorAction is provided by CmdletBinding.
function Get-NetTCPConnection {
    [CmdletBinding()]
    param([int]$LocalPort, [string]$State)

    Assert-AgentCheck ($LocalPort -eq 8787 -and $State -eq 'Listen') 'Readiness must check the configured local listener.'
    $script:probe++

    if ($script:listenerMode -eq 'new-after-old') {
        return [pscustomobject]@{ OwningProcess = $(if ($script:probe -eq 1) { 100 } else { 101 }) }
    }
}

# Return the simulated run information for verified task InputObject.
function Get-ScheduledTaskInfo {
    [CmdletBinding()]
    param([object]$InputObject)

    Assert-AgentCheck ($InputObject -eq $script:task) 'Readiness must inspect the verified boot task.'

    return $script:taskInfo
}

Wait-AgentBootRestart -Port 8787 -PreviousPid 100 -RequestedAt $requestedAt

Assert-AgentCheck ($script:probe -eq 2) 'The old listener must not count as a successful restart.'
$script:listenerMode = 'empty'
$script:task.State = 'Ready'
$script:taskInfo.LastTaskResult = 1
$script:sleeps = 0

Assert-AgentFailure { Wait-AgentBootRestart -Port 8787 -PreviousPid 100 -RequestedAt $requestedAt } 'startup failed. Task result: 1'

Assert-AgentCheck ($script:sleeps -eq 0) 'A failed current task run must be reported immediately.'
$script:taskInfo.LastRunTime = $requestedAt.AddMinutes(-1)

Assert-AgentFailure { Wait-AgentBootRestart -Port 8787 -PreviousPid 100 -RequestedAt $requestedAt -TimeoutSeconds 0 } 'restart timed out. Task state: Ready; result: 1'

Write-Output 'PC Agent restart checks passed: exact task validation, running-task replacement, new listener and failure diagnostics.'

$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$launcher = Join-Path $agentWorkspace 'Screen-Shield-CodeR.vbs'
$script:task = [pscustomobject]@{
    TaskName = 'CodeR Screen Shield ' + $sid
    Principal = [pscustomobject]@{ UserId = $sid }
    Settings = [pscustomobject]@{ Enabled = $true }
    Actions = @([pscustomobject]@{
        WorkingDirectory = $agentWorkspace
        Execute = Join-Path $env:SystemRoot 'System32\wscript.exe'
        Arguments = '"' + $launcher + '" /background'
    })
}
$script:launcherPresent = $true
$script:disabled = 0

# Simulate the launcher being present or absent in the current installation.
function Test-Path {
    param([string]$LiteralPath, [string]$PathType)

    Assert-AgentCheck ($LiteralPath -eq $launcher -and $PathType -eq 'Leaf') 'Only the legacy launcher should be checked.'
    return $script:launcherPresent
}

# Mark only the fixture task disabled.
function Disable-ScheduledTask {
    [CmdletBinding()]
    param([object]$InputObject)

    Assert-AgentCheck ($InputObject -eq $script:task) 'Only the verified legacy task may be disabled.'
    $script:disabled++
    $script:task.Settings.Enabled = $false
}

Disable-RetiredScreenShieldTask -Workspace $agentWorkspace
Assert-AgentCheck ($script:disabled -eq 0) 'An existing launcher must keep its task.'

$script:launcherPresent = $false
$script:task.Actions[0].WorkingDirectory = 'D:\Another Project'
Disable-RetiredScreenShieldTask -Workspace $agentWorkspace
Assert-AgentCheck ($script:disabled -eq 0) 'Another installation must keep its task.'

$script:task.Actions[0].WorkingDirectory = $agentWorkspace
$script:task.Principal.UserId = 'S-1-5-18'
Disable-RetiredScreenShieldTask -Workspace $agentWorkspace
Assert-AgentCheck ($script:disabled -eq 0) 'Another user must keep their task.'

$script:task.Principal.UserId = $sid
Disable-RetiredScreenShieldTask -Workspace $agentWorkspace
Disable-RetiredScreenShieldTask -Workspace $agentWorkspace
Assert-AgentCheck ($script:disabled -eq 1 -and -not $script:task.Settings.Enabled) 'The missing legacy launcher must disable its own task exactly once.'

Write-Output 'Screen Shield migration checks passed.'
