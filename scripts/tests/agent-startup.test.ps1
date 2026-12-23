$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot '..\agent-startup.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$parseErrors)

if ($parseErrors.Count -gt 0) {
    throw ($parseErrors | Out-String)
}

$functionAst = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Read-AgentStartup' }, $true)

. ([scriptblock]::Create($functionAst.Extent.Text))

$source = [IO.File]::ReadAllText($scriptPath)
$source = $source.Replace("(Join-Path `$PSScriptRoot 'install-agent-boot-task.ps1')", "'Install-FixtureBootTask'")
$operation = [scriptblock]::Create($source.Substring($source.IndexOf('$state = Read-AgentStartup', [StringComparison]::Ordinal)))
$agentWorkspace = 'D:\Fixture\Agent'
$startScript = Join-Path $agentWorkspace 'scripts\start-agent.ps1'
$taskName = 'CodeR Agent Boot'
$resumeSubscription = 'fixture-resume-subscription'
$powershellPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$startupDirectory = Join-Path ([IO.Path]::GetTempPath()) ('coder-startup-test-' + [Guid]::NewGuid().ToString('N'))
$startupLink = Join-Path $startupDirectory 'CodeR Agent.lnk'
$NodePath = 'D:\Fixture\node.exe'
$CodexHome = 'D:\Fixture\private\cli\codex'
$ConfigDirectory = 'D:\Fixture\private'
$script:fixtureTask = $null
$script:hasShortcut = $false
$script:removed = @()
$script:saved = 0
$script:installed = 0
$script:installFails = $false
$script:sessionId = 1
$script:fixtureShortcut = [pscustomobject]@{
    WorkingDirectory = $agentWorkspace
    TargetPath = $powershellPath
    Arguments = '"' + $startScript + '"'
    WindowStyle = 7
    Description = ''
}

$script:fixtureShortcut | Add-Member ScriptMethod Save {
    $script:saved++
    $script:hasShortcut = $true
}
$script:fixtureShell = [pscustomobject]@{}

$script:fixtureShell | Add-Member ScriptMethod CreateShortcut { param($path) return $script:fixtureShortcut }

# Assert Condition using Message without changing actual startup settings.
function Assert-Startup {
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) { throw $Message }
}

# Return only the isolated scheduled task fixture; TaskPath and ErrorAction match the real query.
function Get-ScheduledTask {
    param([string]$TaskPath, [string]$ErrorAction)

    return $script:fixtureTask
}

# Report only fixture files as existing; LiteralPath and PathType mirror the system API.
function Test-Path {
    param([string]$LiteralPath, [string]$PathType)

    if ($LiteralPath -eq $startupLink) { return $script:hasShortcut }

    return $LiteralPath -in @($NodePath, $startScript)
}

# Replace COM shortcut creation while retaining ordinary .NET construction through TypeName and ArgumentList.
function New-Object {
    param([string]$TypeName, [object[]]$ArgumentList, [string]$ComObject)

    if ($ComObject) {
        Assert-Startup ($ComObject -eq 'WScript.Shell') 'Unexpected COM operation.'

        return $script:fixtureShell
    }

    return Microsoft.PowerShell.Utility\New-Object @PSBoundParameters
}

# Capture deletion of LiteralPath only; Force and ErrorAction mirror the real command.
function Remove-Item {
    param([string]$LiteralPath, [switch]$Force, [string]$ErrorAction)

    Assert-Startup ($LiteralPath -eq $startupLink) 'Attempted to remove another startup item.'
    $script:removed += $LiteralPath
    $script:hasShortcut = $false
}

# Record enabling the validated InputObject without modifying a scheduled task.
function Enable-ScheduledTask {
    param($InputObject, [string]$ErrorAction)

    $InputObject.Settings.Enabled = $true
}

# Record disabling the validated InputObject without modifying a scheduled task.
function Disable-ScheduledTask {
    param($InputObject, [string]$ErrorAction)

    $InputObject.Settings.Enabled = $false
}

# Simulate an interactive session for Id so tests never depend on the host session.
function Get-Process {
    param([int]$Id)

    return [pscustomobject]@{ SessionId = $script:sessionId }
}

# Create an owned boot task fixture with the actual expected trigger and account type.
function New-FixtureBootTask {
    return [pscustomobject]@{
        TaskName = $taskName
        Principal = [pscustomobject]@{
            UserId = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
            LogonType = 'S4U'
            RunLevel = 'Limited'
        }
        Settings = [pscustomobject]@{ Enabled = $true }
        Triggers = @([pscustomobject]@{
            CimClass = [pscustomobject]@{ CimClassName = 'MSFT_TaskBootTrigger' }
            Enabled = $true
        }, [pscustomobject]@{
            CimClass = [pscustomobject]@{ CimClassName = 'MSFT_TaskEventTrigger' }
            Enabled = $true
            Id = 'CodeRBootResume'
            Subscription = $resumeSubscription
            Delay = 'PT3S'
        })
        Actions = @([pscustomobject]@{
            WorkingDirectory = $agentWorkspace
            Execute = $powershellPath
            Arguments = '"' + $startScript + '" -NodePath "' + $NodePath + '" -CodexHome "' + $CodexHome + '" -ConfigDirectory "' + $ConfigDirectory + '"'
        })
    }
}

# Verify installer parameters without touching the real task; NoStart must preserve the running agent.
function Install-FixtureBootTask {
    param([string]$NodePath, [string]$CodexHome, [string]$ConfigDirectory, [switch]$NoStart)

    Assert-Startup ($NodePath -eq 'D:\Fixture\node.exe' -and $CodexHome -eq 'D:\Fixture\private\cli\codex') 'Installer lost runtime paths.'
    Assert-Startup ($ConfigDirectory -eq 'D:\Fixture\private' -and $NoStart) 'Installer lost private configuration or would start an agent.'
    $script:installed++

    if ($script:installFails) {
        throw 'Fixture administrator confirmation cancelled.'
    }

    $script:fixtureTask = New-FixtureBootTask
}

# Simulate an approved desktop task change; all supplied launch parameters are inspected without execution.
function Start-Process {
    param([string]$FilePath, [string]$ArgumentList, [string]$Verb, [string]$WindowStyle, [switch]$PassThru)

    Assert-Startup ($FilePath -eq $powershellPath -and $Verb -eq 'RunAs' -and $WindowStyle -eq 'Hidden') 'Unexpected elevation command.'
    $script:fixtureTask.Settings.Enabled = $ArgumentList.Contains('-Action enable')

    if (-not $script:fixtureTask.Settings.Enabled) { $script:hasShortcut = $false }
    $result = [pscustomobject]@{ ExitCode = 0 }

    $result | Add-Member ScriptMethod WaitForExit {}

    return $result
}

$Action = 'status'
$state = & $operation | ConvertFrom-Json

Assert-Startup (-not $state.enabled -and $state.mode -eq 'boot') 'Initial boot startup state is incorrect.'
$script:hasShortcut = $true
$state = & $operation | ConvertFrom-Json

Assert-Startup (-not $state.enabled -and $state.mode -eq 'login') 'Legacy login startup must not count as boot startup.'
$Action = 'enable'
$state = & $operation | ConvertFrom-Json

Assert-Startup ($state.enabled -and $state.mode -eq 'boot' -and $script:installed -eq 1 -and $script:saved -eq 0) 'Boot task was not installed.'
Assert-Startup (-not $script:hasShortcut) 'Legacy startup shortcut was not removed after installation.'
$Action = 'disable'
$state = & $operation | ConvertFrom-Json

Assert-Startup (-not $state.enabled -and -not $script:fixtureTask.Settings.Enabled) 'Boot startup was not disabled.'
$script:fixtureTask.Settings.Enabled = $true
$script:hasShortcut = $true
$Action = 'disable'
$state = & $operation | ConvertFrom-Json

Assert-Startup (-not $state.enabled -and -not $script:fixtureTask.Settings.Enabled -and -not $script:hasShortcut) 'Boot and login startup must both be disabled.'
$Action = 'enable'
$state = & $operation | ConvertFrom-Json

Assert-Startup ($state.enabled -and $state.mode -eq 'boot' -and $script:installed -eq 1) 'Existing boot task was not reused.'
$script:fixtureTask.Actions[0].Arguments = '"' + $startScript + '" -CodexHome "D:\OldHome"'
$Action = 'status'
$state = & $operation | ConvertFrom-Json

Assert-Startup (-not $state.enabled) 'A stale CLI configuration must not count as enabled boot startup.'
$Action = 'enable'
$state = & $operation | ConvertFrom-Json

Assert-Startup ($state.enabled -and $script:installed -eq 2) 'Stale boot configuration was not repaired.'
$script:fixtureTask.Principal.LogonType = 'Interactive'
$Action = 'status'
$state = & $operation | ConvertFrom-Json

Assert-Startup (-not $state.enabled) 'An interactive task must not claim to work before login.'
$script:fixtureTask = New-FixtureBootTask
$script:fixtureTask.Triggers[0].Enabled = $false
$state = & $operation | ConvertFrom-Json

Assert-Startup (-not $state.enabled) 'A disabled boot trigger must not count as enabled.'
$script:fixtureTask.Actions[0].WorkingDirectory = 'D:\AnotherProject'
$rejected = $false

try { Read-AgentStartup | Out-Null } catch { $rejected = $true }

Assert-Startup $rejected 'A task from another project must not be changed.'
$script:fixtureTask.Settings.Enabled = $false
$Action = 'enable'
$rejected = $false

try { & $operation | Out-Null } catch { $rejected = $true }

Assert-Startup ($rejected -and $script:installed -eq 2) 'A disabled foreign task must not be overwritten.'
$script:fixtureTask = $null
$script:hasShortcut = $true
$script:installFails = $true
$rejected = $false

try { & $operation | Out-Null } catch { $rejected = $true }

Assert-Startup ($rejected -and $script:hasShortcut) 'Failed installation must retain the legacy startup item.'
$script:installFails = $false
$script:sessionId = 0
$rejected = $false

try { & $operation | Out-Null } catch { $rejected = $true }

Assert-Startup ($rejected -and $script:installed -eq 3) 'Session zero must not attempt to show UAC.'
$script:sessionId = 1
$script:fixtureTask = $null
$script:hasShortcut = $true
$script:fixtureShortcut.WorkingDirectory = 'D:\AnotherProject'
$rejected = $false

try { Read-AgentStartup | Out-Null } catch { $rejected = $true }

Assert-Startup $rejected 'A shortcut from another project must not be changed.'
$script:hasShortcut = $false
$script:fixtureTask = New-FixtureBootTask
$script:fixtureTask.Triggers[0] | Add-Member NoteProperty Delay 'PT30S'
$previousInstalls = $script:installed
$Action = 'enable'
$state = & $operation | ConvertFrom-Json

Assert-Startup ($state.enabled -and $script:installed -eq $previousInstalls + 1) 'Enabling an old delayed boot task must update its schedule.'
$script:fixtureTask.Triggers = @($script:fixtureTask.Triggers[0])
$Action = 'status'
$state = & $operation | ConvertFrom-Json

Assert-Startup ($state.enabled -and $state.error) 'Legacy boot-only tasks must expose the missing fast-start trigger.'
$previousInstalls = $script:installed
$Action = 'enable'
$state = & $operation | ConvertFrom-Json

Assert-Startup ($state.enabled -and -not $state.error -and $script:installed -eq $previousInstalls + 1) 'Retry must upgrade an enabled task lacking fast-start support.'
Write-Output 'Agent startup tests passed; no real startup item, task or process was changed.'
