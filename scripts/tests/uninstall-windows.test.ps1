$ErrorActionPreference = 'Stop'
$testRoot = [IO.Path]::GetFullPath((Join-Path $env:TEMP ('coder-uninstall-system-test-' + [Guid]::NewGuid().ToString('N'))))
$workspace = Join-Path $testRoot 'App With Spaces'
$config = Join-Path $testRoot 'private'
$desktop = Join-Path $testRoot 'desktop'
$startup = Join-Path $testRoot 'startup'
$source = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\uninstall-windows.ps1'))
$currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$uninstallerDirectory = Split-Path -Parent $source

foreach ($directory in @($workspace, $config, $desktop, $startup)) {
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
}

# Assert only fixture data; never invoke actual task or process mutation commands.
# Condition is the fixture assertion and Message identifies the invariant.
function Assert-Uninstall {
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) { throw $Message }
}

$testState = [pscustomobject]@{ removedTasks = @(); stoppedTasks = @(); stopped = @(); processes = @(); tasks = @(); respawnPending = $true; mode = 'normal' }
$testState.stopped = @()
$testState.processes = @(
    [pscustomobject]@{ ProcessId = 800001; ParentProcessId = 1; Name = 'node.exe'; CreationDate = 'fixture-original'; ExecutablePath = 'C:\External\node.exe'; CommandLine = 'node.exe "' + (Join-Path $workspace 'apps\pc-agent\app\main.mjs') + '"' },
    [pscustomobject]@{ ProcessId = 800002; ParentProcessId = 800001; Name = 'codex.exe'; CreationDate = 'fixture-child'; ExecutablePath = 'C:\External\codex.exe'; CommandLine = 'codex app-server' },
    [pscustomobject]@{ ProcessId = 800003; ParentProcessId = 1; Name = 'node.exe'; CreationDate = 'fixture-other'; ExecutablePath = 'C:\External\node.exe'; CommandLine = 'node.exe "' + (Join-Path ($workspace + '-other') 'apps\pc-agent\app\main.mjs') + '"' },
    [pscustomobject]@{ ProcessId = 800004; ParentProcessId = 1; Name = 'Code.exe'; CreationDate = 'fixture-editor'; ExecutablePath = 'C:\External\Code.exe'; CommandLine = 'Code.exe "' + (Join-Path $workspace 'README.md') + '"' },
    [pscustomobject]@{ ProcessId = 800005; ParentProcessId = 800001; Name = 'node.exe'; CreationDate = 'fixture-uninstaller'; ExecutablePath = Join-Path $uninstallerDirectory 'node.exe'; CommandLine = 'node.exe "' + (Join-Path $uninstallerDirectory 'uninstall-server.mjs') + '" --no-browser' },
    [pscustomobject]@{ ProcessId = 800006; ParentProcessId = 800005; Name = 'powershell.exe'; CreationDate = 'fixture-elevation'; ExecutablePath = $powershell; CommandLine = 'powershell.exe -EncodedCommand fixture' },
    [pscustomobject]@{ ProcessId = 800007; ParentProcessId = 800006; Name = 'node.exe'; CreationDate = 'fixture-worker'; ExecutablePath = Join-Path $uninstallerDirectory 'node.exe'; CommandLine = 'node.exe "' + (Join-Path $uninstallerDirectory 'uninstall-worker.mjs') + '"' },
    [pscustomobject]@{ ProcessId = 800008; ParentProcessId = 800007; Name = 'powershell.exe'; CreationDate = 'fixture-helper'; ExecutablePath = $powershell; CommandLine = 'powershell.exe -File "' + $source + '"' },
    [pscustomobject]@{ ProcessId = 800009; ParentProcessId = 800001; Name = 'node.exe'; CreationDate = 'fixture-other-staging'; ExecutablePath = Join-Path ($uninstallerDirectory + '-other') 'node.exe'; CommandLine = 'node.exe "' + (Join-Path ($uninstallerDirectory + '-other') 'uninstall-server.mjs') + '"' }
)

for ($index = 0; $index -lt $testState.processes.Count; $index++) {
    $testState.processes[$index].CreationDate = ([datetime]'2026-11-07T01:00:00Z').AddSeconds($index)
}

$testState.processes += @(
    [pscustomobject]@{ ProcessId = 800030; ParentProcessId = 800001; Name = 'VendorService.exe'; CreationDate = [datetime]'2026-11-06T01:00:00Z'; ExecutablePath = 'C:\Vendor\service.exe'; CommandLine = '' },
    [pscustomobject]@{ ProcessId = 800031; ParentProcessId = 800001; Name = 'RegisteredService.exe'; CreationDate = [datetime]'2026-11-07T01:00:01Z'; ExecutablePath = 'C:\Vendor\registered.exe'; CommandLine = '' },
    [pscustomobject]@{ ProcessId = 800032; ParentProcessId = 800002; Name = 'ProtectedService.exe'; CreationDate = [datetime]'2026-11-07T01:00:02Z'; ExecutablePath = $null; CommandLine = $null },
    [pscustomobject]@{ ProcessId = 800033; ParentProcessId = 800030; Name = 'VendorHelper.exe'; CreationDate = [datetime]'2026-11-07T01:00:02Z'; ExecutablePath = 'C:\Vendor\helper.exe'; CommandLine = '' }
)
$testState.tasks = @(
    [pscustomobject]@{ TaskName = ('CodeR Screen Shield ' + $currentSid); State = 'Running'; Principal = @{ UserId = $currentSid }; Actions = @(@{ WorkingDirectory = $workspace; Execute = $powershell; Arguments = '-File "' + (Join-Path $workspace 'scripts\screen-shield.ps1') + '" -Background' }) },
    [pscustomobject]@{ TaskName = 'CodeR Agent Boot'; State = 'Ready'; Principal = @{ UserId = $currentSid }; Actions = @(@{ WorkingDirectory = $workspace; Execute = $powershell; Arguments = '-File "' + (Join-Path $workspace 'scripts\start-agent.ps1') + '"' }) },
    [pscustomobject]@{ TaskName = 'CodeR Clash Desktop Handoff'; State = 'Ready'; Principal = @{ UserId = $currentSid }; Actions = @(@{ WorkingDirectory = $workspace; Execute = $powershell; Arguments = '-File "' + (Join-Path $workspace 'scripts\restore-clash-desktop.ps1') + '"' }) },
    [pscustomobject]@{ TaskName = 'CodeR Clash Desktop'; State = 'Ready'; Principal = @{ UserId = $currentSid }; Actions = @(@{ WorkingDirectory = $workspace + '-other'; Execute = $powershell; Arguments = '-File "' + (Join-Path ($workspace + '-other') 'scripts\start-clash-desktop.ps1') + '"' }) },
    [pscustomobject]@{ TaskName = ('CodeR Desktop Action ' + $currentSid); State = 'Ready'; Principal = @{ UserId = $currentSid }; Actions = @(@{ WorkingDirectory = $config; Execute = 'wscript.exe'; Arguments = '//B "' + (Join-Path $config 'desktop-action.vbs') + '"' }) }
)

# Return fixture tasks without reading or changing the real Task Scheduler.
# TaskPath and ErrorAction mirror the real cmdlet's arguments.
function Get-ScheduledTask {
    param([string]$TaskPath, [string]$ErrorAction)

    return $testState.tasks
}

# Capture only task unregister operations in memory.
# InputObject is the fixture task; Confirm and ErrorAction mirror the system cmdlet.
function Unregister-ScheduledTask {
    param($InputObject, [bool]$Confirm, [string]$ErrorAction)

    $testState.removedTasks += $InputObject.TaskName
}

# Record stopping the owned tray task without affecting real desktop processes.
function Stop-ScheduledTask {
    param($InputObject, [string]$ErrorAction)

    Assert-Uninstall ($InputObject.TaskName -eq ('CodeR Screen Shield ' + $currentSid)) 'Unexpected running task selected.'
    $testState.stoppedTasks += $InputObject.TaskName
}

# Return the current fixture process snapshot or one identity for the TOCTOU recheck.
# ClassName, Filter and ErrorAction mirror the system process query.
function Get-CimInstance {
    param([string]$ClassName, [string]$Filter, [string]$ErrorAction)

    if ($ClassName -eq 'Win32_Service') { return [pscustomobject]@{ ProcessId = 800031 } }

    if ($Filter -match '^ProcessId = (\d+)$') {
        $expected = [int]$Matches[1]

        if ($testState.mode -eq 'reused' -and $expected -eq 800020) {
            $testState.processes = @([pscustomobject]@{ ProcessId = 800020; ParentProcessId = 1; Name = 'node.exe'; CreationDate = 'fixture-replacement'; ExecutablePath = 'C:\External\node.exe'; CommandLine = 'node.exe other-project.mjs' })
        }

        return $testState.processes | Where-Object { $_.ProcessId -eq $expected }
    }

    # Reproduce a service restarted after the first snapshot and stop request.
    if ($testState.respawnPending -and $testState.stopped -contains 800001) {
        $testState.respawnPending = $false
        $testState.processes += @(
            [pscustomobject]@{ ProcessId = 800010; ParentProcessId = 1; Name = 'node.exe'; CreationDate = [datetime]'2026-11-07T02:00:00Z'; ExecutablePath = 'C:\External\node.exe'; CommandLine = 'node.exe "' + (Join-Path $workspace 'scripts\release-web.mjs') + '"' },
            [pscustomobject]@{ ProcessId = 800011; ParentProcessId = 800010; Name = 'codex.exe'; CreationDate = [datetime]'2026-11-07T02:00:01Z'; ExecutablePath = 'C:\External\codex.exe'; CommandLine = 'codex app-server' }
        )
    }

    return $testState.processes
}

# Polling in this in-memory test must not wait on the real system clock.
# Milliseconds matches the production polling call.
function Start-Sleep {
    param([int]$Milliseconds)
}

# Remove only an in-memory fake process; real PIDs cannot be stopped by this test.
# InputObject, Force and ErrorAction mirror the system cmdlet arguments.
function Stop-Process {
    param($InputObject, [switch]$Force, [string]$ErrorAction)

    $Id = $InputObject.Id
    Assert-Uninstall ($Id -in @(800001, 800002, 800009, 800010, 800011, 800020)) 'Unrelated process or active uninstaller selected for termination.'
    $testState.stopped += $Id

    if ($testState.mode -eq 'denied') { throw 'fixture access denied' }
    if ($testState.mode -eq 'persistent') { return }
    $testState.processes = @($testState.processes | Where-Object { $_.ProcessId -ne $Id })

    if ($testState.mode -eq 'vanished') { throw 'fixture process has already exited' }
}

# Pin a fixture handle without reading an actual operating-system process.
# Id is one of the synthetic process identities; ErrorAction mirrors Get-Process.
function Get-Process {
    param([int]$Id, [string]$ErrorAction)

    $running = [pscustomobject]@{ Id = $Id; Handle = 1 }
    $running | Add-Member -MemberType ScriptMethod -Name Dispose -Value {}

    return $running
}

try {
    $plan = Join-Path $testRoot 'plan.json'
    $result = Join-Path $testRoot 'result.json'
    @{ installation = @{ path = $workspace }; configuration = @{ path = $config }; windows = @{ sid = $currentSid; desktop = $desktop; startup = $startup } } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $plan -Encoding UTF8

    . $source -Plan $plan -Result $result -KeepConfig 1 -Elevated
    $state = Get-Content -LiteralPath $result -Encoding UTF8 -Raw | ConvertFrom-Json
    Assert-Uninstall $state.ok ('System cleanup failed: ' + $state.error)
    Assert-Uninstall ($testState.removedTasks.Count -eq 4 -and $testState.removedTasks -contains ('CodeR Screen Shield ' + $currentSid) -and $testState.removedTasks -contains 'CodeR Clash Desktop Handoff' -and $testState.removedTasks -notcontains 'CodeR Clash Desktop') ('Own companion tasks must be removed and foreign workspace task must survive: ' + ($testState.removedTasks -join ', '))
    Assert-Uninstall ($testState.stopped.Count -eq 5) 'Original and restarted services and their children must stop.'
    Assert-Uninstall ($testState.stopped -contains 800010 -and $testState.stopped -contains 800011) 'A service and child restarted while waiting must be stopped in the same attempt.'
    Assert-Uninstall ($testState.stoppedTasks -contains ('CodeR Screen Shield ' + $currentSid)) 'Running screen shield must stop before uninstalling.'
    Assert-Uninstall ($testState.processes.Count -eq 10) 'Other Node process, editor, services and current uninstaller descendants must survive.'
    Assert-Uninstall (Test-Path -LiteralPath $workspace) 'System helper must leave deletion to the validated worker.'
    Assert-Uninstall (Test-UninstallCommand ('node.exe other.mjs --directory "' + $config + '"') $config) 'Shared configuration directory passed as an exact argument must be detected.'
    Assert-Uninstall (-not (Test-UninstallCommand ('node.exe other.mjs --directory "' + $config + '-other"') $config)) 'Adjacent configuration directory must not match.'
    $shieldExecutable = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'CodeR\screen-shield\CodeR.ScreenShield.0123456789abcdef.exe'
    $shieldProcess = [pscustomobject]@{ Name = 'CodeR.ScreenShield.0123456789abcdef.exe'; ExecutablePath = $shieldExecutable; CommandLine = '"' + $shieldExecutable + '" --workspace "' + $workspace + '"' }
    Assert-Uninstall (Test-WorkspaceProcess $shieldProcess) 'Manual GUI shield instance must be recognized for this workspace.'
    $shieldProcess.CommandLine = '"' + $shieldExecutable + '" --workspace "' + $workspace + '-other"'
    Assert-Uninstall (-not (Test-WorkspaceProcess $shieldProcess)) 'Another workspace GUI instance must survive.'

    foreach ($entry in @('claude\main', 'claude\login', 'grok\main', 'deepseek\main', 'api\main')) {
        foreach ($layout in @(@{ directory = 'src'; extension = '.ts' }, @{ directory = 'app'; extension = '.mjs' })) {
            $relative = 'apps\pc-agent\' + $layout.directory + '\' + $entry + $layout.extension
            $own = [pscustomobject]@{ Name = 'node.exe'; ExecutablePath = 'C:\External\node.exe'; CommandLine = 'node.exe "' + (Join-Path $workspace $relative) + '"' }
            $other = [pscustomobject]@{ Name = 'node.exe'; ExecutablePath = 'C:\External\node.exe'; CommandLine = 'node.exe "' + (Join-Path ($workspace + '-other') $relative) + '"' }

            Assert-Uninstall (Test-WorkspaceProcess $own) ('Standalone CLI agent must be selected: ' + $relative)
            Assert-Uninstall (-not (Test-WorkspaceProcess $other)) ('Adjacent installation must survive: ' + $relative)
        }
    }

    foreach ($mode in @('reused', 'vanished', 'denied', 'persistent')) {
        $testState.mode = $mode
        $testState.stopped = @()
        $testState.tasks = @()
        $testState.processes = @([pscustomobject]@{ ProcessId = 800020; ParentProcessId = 1; Name = 'node.exe'; CreationDate = 'fixture-original'; ExecutablePath = 'C:\External\node.exe'; CommandLine = 'node.exe "' + (Join-Path $workspace 'apps\pc-agent\app\main.mjs') + '"' })
        . $source -Plan $plan -Result $result -KeepConfig 1 -Elevated
        $state = Get-Content -LiteralPath $result -Raw -Encoding UTF8 | ConvertFrom-Json

        if ($mode -eq 'reused') {
            Assert-Uninstall ($state.ok -and $testState.stopped.Count -eq 0) 'A reused PID from another project must survive.'
        } elseif ($mode -eq 'vanished') {
            Assert-Uninstall $state.ok 'A child exiting before the stop request must not fail uninstall.'
        } elseif ($mode -eq 'denied') {
            Assert-Uninstall (-not $state.ok -and $state.error -match 'fixture access denied') 'A real stop permission failure must remain an explicit error.'
        } else {
            Assert-Uninstall (-not $state.ok -and $state.error -match 'PID 800020' -and $testState.stopped.Count -le 99) 'A service that cannot exit must fail with its identity after bounded retries.'
        }

        Assert-Uninstall (Test-Path -LiteralPath $workspace) 'Stop failures must never delete the installation.'
    }

    Write-Output 'Windows uninstall task ownership, service descendants and unrelated process protection passed.'
} finally {
    $checked = [IO.Path]::GetFullPath($testRoot)
    $expectedParent = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\') + '\'

    if (-not $checked.StartsWith($expectedParent, [StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($checked) -notlike 'coder-uninstall-system-test-*') { throw 'Fixture cleanup boundary mismatch.' }

    Remove-Item -LiteralPath $checked -Recurse -Force
}
