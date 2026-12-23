$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot '..\agent-startup.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$parseErrors)

if ($parseErrors.Count -gt 0) {
    throw ($parseErrors | Out-String)
}

$definition = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Start-AgentBootCheck' }, $true)

. ([scriptblock]::Create($definition.Extent.Text))

# Assert a fixture condition without running any actual scheduled task.
function Assert-BootStart {
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) {
        throw $Message
    }
}

$script:task = [pscustomobject]@{ TaskName = 'CodeR Agent Boot'; State = 'Ready' }
$script:baseline = [DateTime]::Now.AddMinutes(-1)
$script:starts = 0
$script:reads = 0
$script:sleeps = 0
$script:result = 0
$script:stale = $false

# Return the fixture task only after verifying the fixed task name and path.
function Get-ScheduledTask {
    [CmdletBinding()]
    param([string]$TaskName, [string]$TaskPath)

    Assert-BootStart ($TaskName -eq $script:task.TaskName -and $TaskPath -eq '\') 'Unexpected task query.'

    return $script:task
}

# Simulate the scheduler's previous result followed by the current attempt.
function Get-ScheduledTaskInfo {
    [CmdletBinding()]
    param([object]$InputObject)

    $script:reads++

    return [pscustomobject]@{
        LastRunTime = $(if ($script:reads -eq 1 -or $script:stale) { $script:baseline } else { $script:baseline.AddSeconds(30) })
        LastTaskResult = $script:result
    }
}

# Count real-task requests without starting a process or desktop substitute.
function Start-ScheduledTask {
    [CmdletBinding()]
    param([object]$InputObject)

    Assert-BootStart ($InputObject -eq $script:task) 'Only the owned boot task may be started.'
    $script:starts++
}

# Record fixture polling without sleeping.
function Start-Sleep {
    param([int]$Milliseconds)

    $script:sleeps++
}

Start-AgentBootCheck -Task $script:task

Assert-BootStart ($script:starts -eq 1 -and $script:reads -eq 2) 'The real boot task must be started and its new result checked.'
$script:task.State = 'Running'
$script:reads = 0
$script:result = 2147943726
$failure = ''

try {
    Start-AgentBootCheck -Task $script:task -TimeoutSeconds 0
} catch {
    $failure = $_.Exception.Message
}

Assert-BootStart ($script:starts -eq 1 -and $failure.Contains('规定时间')) 'A running task must not be started twice or mistaken for ready.'
$script:task.State = 'Ready'
$script:reads = 0
$failure = ''

try {
    Start-AgentBootCheck -Task $script:task
} catch {
    $failure = $_.Exception.Message
}

Assert-BootStart ($failure.Contains('2147943726')) 'Scheduler failures must preserve their real diagnostic code.'
$script:result = 0
$script:stale = $true
$script:reads = 0
$failure = ''

try {
    Start-AgentBootCheck -Task $script:task -TimeoutSeconds 0
} catch {
    $failure = $_.Exception.Message
}

Assert-BootStart ($failure.Contains('规定时间')) 'An old successful result must not count as a new successful start.'
Write-Output 'Boot task execution tests passed; no real task or service was changed.'
