$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot '..\install-agent-boot-task.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$parseErrors)

if ($parseErrors.Count -gt 0) {
    throw ($parseErrors | Out-String)
}

# Assert Condition with Message while all scheduler calls use isolated fixtures.
function Assert-BootTask {
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) {
        throw $Message
    }
}

$agentWorkspace = 'D:\Fixture\PC Agent'
$startScript = Join-Path $agentWorkspace 'scripts\start-agent.ps1'
$powershellPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$NodePath = 'D:\Fixture\Node JS\node.exe'
$CodexHome = 'D:\Fixture\Private\cli\codex'
$ConfigDirectory = 'D:\Fixture\Private'
$UserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$taskName = 'CodeR Agent Boot'
$resumeSubscription = "<QueryList><Query Id='0' Path='System'><Select Path='System'>*[System[(Provider[@Name='Microsoft-Windows-Kernel-Boot'] and EventID=27) or (Provider[@Name='Microsoft-Windows-Power-Troubleshooter'] and EventID=1)]]</Select></Query></QueryList>"
$PSCommandPath = $scriptPath
$script:registrations = 0
$existingTask = [pscustomobject]@{
    Principal = [pscustomobject]@{ UserId = $UserSid }
    Actions = @([pscustomobject]@{
        WorkingDirectory = $agentWorkspace
        Execute = $powershellPath
        Arguments = '"' + $startScript + '" -CodexHome "D:\OldHome"'
    })
}
$guard = $ast.Find({ param($node) $node -is [Management.Automation.Language.IfStatementAst] -and $node.Clauses[0].Item1.Extent.Text -eq '$existingTask' }, $true)

& ([scriptblock]::Create($guard.Extent.Text))
$existingTask.Actions[0].WorkingDirectory = 'D:\AnotherProject'
$rejected = $false

try {
    & ([scriptblock]::Create($guard.Extent.Text))
} catch {
    $rejected = $true
}

Assert-BootTask $rejected 'Installer must reject tasks owned by another workspace.'
$existingTask.Actions[0].WorkingDirectory = $agentWorkspace
$existingTask.Principal.UserId = 'S-1-5-18'
$rejected = $false

try {
    & ([scriptblock]::Create($guard.Extent.Text))
} catch {
    $rejected = $true
}

Assert-BootTask $rejected 'Installer must reject another user even for the same workspace.'
$elevation = $ast.Find({ param($node) $node -is [Management.Automation.Language.AssignmentStatementAst] -and $node.Left.Extent.Text -eq '$installArguments' -and $node.Operator -eq 'Equals' }, $true)

. ([scriptblock]::Create($elevation.Extent.Text))
Assert-BootTask ($installArguments.Contains('-UserSid "' + $UserSid + '"') -and $installArguments.Contains('-ConfigDirectory "' + $ConfigDirectory + '"')) 'Elevation lost the original account or custom configuration.'

# Capture Execute, Argument and WorkingDirectory without creating a real scheduler action.
function New-ScheduledTaskAction {
    param([string]$Execute, [string]$Argument, [string]$WorkingDirectory)

    return [pscustomobject]@{ Execute = $Execute; Arguments = $Argument; WorkingDirectory = $WorkingDirectory }
}

# Require AtStartup so an interactive login trigger cannot accidentally replace boot startup.
function New-ScheduledTaskTrigger {
    param([switch]$AtStartup)

    Assert-BootTask $AtStartup 'Task must trigger at boot.'

    return [pscustomobject]@{ Delay = '' }
}

# Validate the fixed event subscription without creating a real scheduler trigger.
function Get-CimClass {
    param([string]$Namespace, [string]$ClassName)

    Assert-BootTask ($Namespace -eq 'Root/Microsoft/Windows/TaskScheduler' -and $ClassName -eq 'MSFT_TaskEventTrigger') 'Event trigger must retain the native scheduler class hierarchy.'

    if ($script:nativeCim) {
        return CimCmdlets\Get-CimClass @PSBoundParameters
    }

    return [pscustomobject]@{ CimClassName = $ClassName }
}

# Return an isolated instance of the native event class and inspect its startup subscription.
function New-CimInstance {
    param([object]$CimClass, [switch]$ClientOnly, [hashtable]$Property)

    Assert-BootTask ($CimClass.CimClassName -eq 'MSFT_TaskEventTrigger' -and $ClientOnly) 'Fast-start trigger must use the system scheduler schema.'
    Assert-BootTask ($Property.Id -eq 'CodeRBootResume' -and $Property.Enabled -and $Property.Delay -eq 'PT3S' -and $Property.Subscription -eq $resumeSubscription) 'Fast-start event query or enabled state was lost.'

    if ($script:nativeCim) {
        return CimCmdlets\New-CimInstance @PSBoundParameters
    }

    return [pscustomobject]$Property
}

# Validate UserId, LogonType and RunLevel before returning the isolated principal.
function New-ScheduledTaskPrincipal {
    param([string]$UserId, [string]$LogonType, [string]$RunLevel)

    Assert-BootTask ($UserId -eq $UserSid -and $LogonType -eq 'S4U' -and $RunLevel -eq 'Limited') 'Task must run before login as its ordinary owner.'

    return [pscustomobject]@{ UserId = $UserId; LogonType = $LogonType; RunLevel = $RunLevel }
}

# Validate battery, retry, timeout and instance settings without calling Task Scheduler.
function New-ScheduledTaskSettingsSet {
    param([switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries, [switch]$StartWhenAvailable,
        [TimeSpan]$ExecutionTimeLimit, [string]$MultipleInstances, [int]$RestartCount, [TimeSpan]$RestartInterval)

    Assert-BootTask ($AllowStartIfOnBatteries -and $DontStopIfGoingOnBatteries -and $StartWhenAvailable) 'Task must support battery power and delayed availability.'
    Assert-BootTask ($ExecutionTimeLimit.TotalMinutes -eq 3 -and $MultipleInstances -eq 'IgnoreNew' -and $RestartCount -eq 3 -and $RestartInterval.TotalMinutes -eq 1) 'Startup retry or duplicate prevention settings were lost.'

    return [pscustomobject]@{}
}

# Check the TaskName, Action, Trigger, Principal, Settings, Description and Force registration inputs.
function Register-ScheduledTask {
    param([string]$TaskName, $Action, $Trigger, $Principal, $Settings, [string]$Description, [switch]$Force)

    Assert-BootTask ($TaskName -eq 'CodeR Agent Boot' -and $Force -and @($Trigger).Count -eq 2 -and $Trigger[0].Delay -eq 'PT3S' -and $Trigger[1].Id -eq 'CodeRBootResume') 'Boot task must cover cold boot and fast startup without duplicate instances.'
    Assert-BootTask ($Action.WorkingDirectory -eq $agentWorkspace -and $Action.Execute -eq $powershellPath) 'Boot action lost its workspace.'
    Assert-BootTask ($Action.Arguments.Contains('-ConfigDirectory "' + $ConfigDirectory + '"') -and $Action.Arguments.Contains('-CodexHome "' + $CodexHome + '"') -and $Action.Arguments.Contains('-NodePath "' + $NodePath + '"')) 'Boot action lost runtime or private paths.'
    $script:registrations++
}

$source = [IO.File]::ReadAllText($scriptPath)
$start = $source.IndexOf('$action = New-ScheduledTaskAction', [StringComparison]::Ordinal)
$end = $source.IndexOf('if (-not $NoStart) {', $start, [StringComparison]::Ordinal)

& ([scriptblock]::Create($source.Substring($start, $end - $start)))
Assert-BootTask ($script:registrations -eq 1) 'Expected a single boot task registration.'
$query = ([xml]$resumeSubscription).QueryList.Query.Select.InnerText

foreach ($event in @(
    @{ Provider = 'Microsoft-Windows-Kernel-Boot'; Id = 27; Matches = $true },
    @{ Provider = 'Microsoft-Windows-Power-Troubleshooter'; Id = 1; Matches = $true },
    @{ Provider = 'Microsoft-Windows-Kernel-Boot'; Id = 13; Matches = $false },
    @{ Provider = 'Another-Application'; Id = 27; Matches = $false }
)) {
    $document = [xml]("<Event><System><Provider Name='" + $event.Provider + "'/><EventID>" + $event.Id + '</EventID></System></Event>')

    Assert-BootTask ([bool]$document.SelectSingleNode($query) -eq $event.Matches) 'Event query matched the wrong system startup event.'
}

# Build a native in-memory task as well: mocks cannot detect CIM inheritance/binder failures.
$script:nativeCim = $true

foreach ($name in @('$eventClass', '$resumeTrigger')) {
    $assignment = $ast.Find({ param($node) $node -is [Management.Automation.Language.AssignmentStatementAst] -and $node.Left.Extent.Text -eq $name }, $true)

    . ([scriptblock]::Create($assignment.Extent.Text))
}

$nativeTask = ScheduledTasks\New-ScheduledTask -Trigger @((ScheduledTasks\New-ScheduledTaskTrigger -AtStartup), $resumeTrigger) -Action (ScheduledTasks\New-ScheduledTaskAction -Execute 'cmd.exe')

Assert-BootTask ($nativeTask.Triggers.Count -eq 2) 'Native task definition must accept both trigger classes.'
Write-Output 'Boot task installer tests passed; no real task, process or configuration was changed.'
