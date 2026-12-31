$ErrorActionPreference = 'Stop'
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('coder-native-boundary-' + [Guid]::NewGuid().ToString('N'))
$testWorkspace = Join-Path $testRoot 'CodeR'
$testConfig = Join-Path $testRoot 'private'

. (Join-Path $PSScriptRoot '..\windows-native-installer.ps1') -Workspace $testWorkspace -ConfigDirectory $testConfig -FunctionsOnly

# Fail on a violated installation boundary without touching real services.
# Condition is the expected invariant; Message identifies the regression.
function Assert-NativeSetup {
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) { throw $Message }
}

$testState = @{ stopped = @(); mode = 'normal'; processes = @(
    [pscustomobject]@{ ProcessId = 910001; ParentProcessId = 1; Name = 'node.exe'; ExecutablePath = (Join-Path $testWorkspace 'runtime\node\node.exe'); CommandLine = 'node agent'; CreationDate = [datetime]'2026-11-07T01:00:00Z' },
    [pscustomobject]@{ ProcessId = 910002; ParentProcessId = 910001; Name = 'codex.exe'; ExecutablePath = 'C:\isolated-cli\codex.exe'; CommandLine = 'codex app-server'; CreationDate = [datetime]'2026-11-07T01:00:01Z' },
    [pscustomobject]@{ ProcessId = 910003; ParentProcessId = 1; Name = 'node.exe'; ExecutablePath = (Join-Path ($testWorkspace + '-other') 'runtime\node\node.exe'); CommandLine = 'node other'; CreationDate = [datetime]'2026-11-07T01:00:00Z' },
    [pscustomobject]@{ ProcessId = 910004; ParentProcessId = 1; Name = 'powershell.exe'; ExecutablePath = 'C:\Windows\powershell.exe'; CommandLine = ('powershell -File "' + (Join-Path $testWorkspace 'scripts\start-agent.ps1') + '"'); CreationDate = [datetime]'2026-11-07T01:00:00Z' },
    # Isolated fixtures: historical parent IDs and system services are not CodeR descendants.
    [pscustomobject]@{ ProcessId = 910005; ParentProcessId = 910001; Name = 'LNVDispatcherService.exe'; ExecutablePath = 'C:\vendor\LNVDispatcherService.exe'; CommandLine = ''; CreationDate = [datetime]'2026-11-06T01:00:00Z' },
    [pscustomobject]@{ ProcessId = 910006; ParentProcessId = 910001; Name = 'VendorService.exe'; ExecutablePath = 'C:\vendor\service.exe'; CommandLine = ''; CreationDate = [datetime]'2026-11-07T01:00:01Z' },
    [pscustomobject]@{ ProcessId = 910007; ParentProcessId = 910002; Name = 'LNVDispatcherService.exe'; ExecutablePath = $null; CommandLine = $null; CreationDate = [datetime]'2026-11-07T01:00:02Z' },
    [pscustomobject]@{ ProcessId = 910008; ParentProcessId = 910002; Name = 'rg.exe'; ExecutablePath = 'C:\isolated-cli\rg.exe'; CommandLine = 'rg pattern'; CreationDate = [datetime]'2026-11-07T01:00:02Z' },
    [pscustomobject]@{ ProcessId = 910009; ParentProcessId = 910005; Name = 'vendor-helper.exe'; ExecutablePath = 'C:\vendor\helper.exe'; CommandLine = ''; CreationDate = [datetime]'2026-11-07T01:00:02Z' },
    [pscustomobject]@{ ProcessId = 910010; ParentProcessId = 1; Name = 'powershell.exe'; ExecutablePath = 'C:\Windows\powershell.exe'; CommandLine = ('powershell -File "' + (Join-Path $testWorkspace 'scripts\desktop-pet\windows.ps1') + '"'); CreationDate = [datetime]'2026-11-07T01:00:00Z' },
    [pscustomobject]@{ ProcessId = 910011; ParentProcessId = 1; Name = 'powershell.exe'; ExecutablePath = 'C:\Windows\powershell.exe'; CommandLine = ('powershell -File "' + (Join-Path $testConfig 'desktop-pet\windows.ps1') + '"'); CreationDate = [datetime]'2026-11-07T01:00:00Z' },
    [pscustomobject]@{ ProcessId = 910012; ParentProcessId = 1; Name = 'powershell.exe'; ExecutablePath = 'C:\Windows\powershell.exe'; CommandLine = ('powershell -File "' + (Join-Path ($testWorkspace + '-other') 'scripts\desktop-pet\windows.ps1') + '"'); CreationDate = [datetime]'2026-11-07T01:00:00Z' }
) }

# Return an immutable process snapshot or recheck the requested PID.
# Filter contains the exact numeric PID requested by the installer.
function Get-CimInstance {
    param([string]$ClassName, [string]$Filter)

    if ($ClassName -eq 'Win32_Service') { return [pscustomobject]@{ ProcessId = 910006 } }
    if ($testState.mode -eq 'boot-hidden') { return @() }

    if ($Filter) {
        $wanted = [int]($Filter -replace '\D', '')

        if ($wanted -eq 910002 -and $testState.mode -eq 'vanished' -and $testState.stopped -contains $wanted) { return $null }

        if ($wanted -eq 910002 -and $testState.mode -eq 'reused') {
            return [pscustomobject]@{ ProcessId = $wanted; CreationDate = 'replacement' }
        }

        return $testState.processes | Where-Object { $_.ProcessId -eq $wanted }
    }

    return $testState.processes
}

# Capture the stop request; this test never stops operating-system processes.
# InputObject is the pinned fixture process; Force follows the production command contract.
function Stop-Process {
    param($InputObject, [switch]$Force)

    $testState.stopped += $InputObject.Id
    if ($InputObject.Id -eq 910001 -and $testState.nodeLock) { $testState.nodeLock.Dispose() }

    if ($InputObject.Id -eq 910002 -and $testState.mode -eq 'vanished') { throw 'Process no longer exists.' }
    if ($InputObject.Id -eq 910002 -and $testState.mode -eq 'denied') { throw 'Access denied.' }
}

# Return a process handle fixture without inspecting or stopping real OS processes.
# Id is a fixture PID; ErrorAction follows the built-in command contract.
function Get-Process {
    param([int]$Id, [string]$ErrorAction)

    if ($Id -eq 910099) { return $null }

    $running = [pscustomobject]@{ Id = $Id; Handle = 1 }
    $running | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { param($Timeout) return $true }
    $running | Add-Member -MemberType ScriptMethod -Name Dispose -Value {}

    return $running
}

Assert-NativeSetup (Test-NativeInstallerPath (Join-Path $testWorkspace 'runtime\node.exe') $testWorkspace) 'Owned path must match.'
Assert-NativeSetup (-not (Test-NativeInstallerPath ($testWorkspace + '-other') $testWorkspace)) 'Adjacent installation must not match.'

foreach ($target in @([IO.Path]::GetPathRoot($testWorkspace).TrimEnd('\'), [Environment]::GetFolderPath('UserProfile'), $testConfig, (Join-Path $testConfig 'nested'))) {
    $rejected = $false

    try { Assert-NativeInstallerTarget $target $testConfig } catch { $rejected = $true }
    Assert-NativeSetup $rejected ('Unsafe target accepted: ' + $target)
}

Assert-NativeInstallerTarget $testWorkspace $testConfig
Stop-NativeInstallerServices $testWorkspace
Assert-NativeSetup ($testState.stopped.Count -eq 6) 'Expected owned Node, CLI, task subprocess, startup script and both desktop pet entry modes.'
Assert-NativeSetup ($testState.stopped -notcontains 910003) 'Another installation was selected for termination.'

foreach ($unrelated in @(910005, 910006, 910007, 910009, 910012)) {
    Assert-NativeSetup ($testState.stopped -notcontains $unrelated) 'An unrelated service or historical parent PID must not block the first install attempt.'
}

Assert-NativeSetup ($testState.stopped -contains 910008) 'A verified CLI task subprocess must still stop with its installation.'
Assert-NativeSetup ($testState.stopped -contains 910010 -and $testState.stopped -contains 910011) 'Detached desktop pets must stop before replacing program files.'

$testState.mode = 'vanished'
$testState.stopped = @()
Stop-NativeInstallerServices $testWorkspace
Assert-NativeSetup ($testState.stopped -contains 910002) 'The disappeared-child regression was not exercised.'

$testState.mode = 'reused'
$testState.stopped = @()
Stop-NativeInstallerServices $testWorkspace
Assert-NativeSetup ($testState.stopped -notcontains 910002) 'A reused PID must never be stopped.'

$testState.mode = 'denied'
$denied = $false

try { Stop-NativeInstallerServices $testWorkspace } catch { $denied = $_.Exception.Message -match 'Access denied' }
Assert-NativeSetup $denied 'A real permission failure must still prevent replacement of a running installation.'
$testState.mode = 'normal'

New-Item -ItemType Directory -Path $testRoot | Out-Null

try {
    $nodeFile = Join-Path $testWorkspace 'runtime\node\node.exe'
    $null = New-Item -ItemType Directory -Path (Split-Path -Parent $nodeFile) -Force
    [IO.File]::WriteAllText($nodeFile, 'original Node')
    $installLock = Join-Path $testWorkspace '.coder-install.lock'
    $previousRecord = '{"pid":910099,"nativeInstaller":true}'
    $lockedNode = [IO.File]::OpenRead($nodeFile)

    function Test-NativeInstallerAdministrator { return $true }

    try {
        $blocked = $false
        try { Start-NativeInstallerOverwrite $testWorkspace $PID } catch { $blocked = $_.Exception.Message -like '*node.exe*' }
        Assert-NativeSetup $blocked 'A locked Node file must block installation before extraction.'
        Assert-NativeSetup (-not (Test-Path -LiteralPath $installLock)) 'A failed preparation must release its lock for the existing installation.'

        [IO.File]::WriteAllText($installLock, $previousRecord)
        $blocked = $false
        try { Start-NativeInstallerOverwrite $testWorkspace $PID } catch { $blocked = $_.Exception.Message -like '*node.exe*' }
        Assert-NativeSetup $blocked 'A retry with a locked Node file must still block extraction.'
        Assert-NativeSetup ([IO.File]::ReadAllText($installLock) -eq $previousRecord) 'A failed preparation must restore a pre-existing lock.'
    } finally {
        $lockedNode.Dispose()
    }

    Start-NativeInstallerOverwrite $testWorkspace $PID
    $preparedRecord = Read-NativeInstallRecord $installLock
    Assert-NativeSetup ($preparedRecord.nativeInstaller -eq $true -and $preparedRecord.pid -eq $PID) 'A successful preparation must leave the wizard lock in place.'
    [IO.File]::Delete($installLock)

    Wait-NativeInstallerRuntimeWritable $testWorkspace
    Assert-NativeSetup ([IO.File]::ReadAllText($nodeFile) -eq 'original Node') 'Checking Node must not change it.'
    $testState.stopped = @()
    $testState.nodeLock = [IO.File]::OpenRead($nodeFile)

    try {
        Wait-NativeInstallerRuntimeWritable $testWorkspace
        Assert-NativeSetup ($testState.stopped -contains 910001) 'Retry must stop the owning CodeR Node process and proceed.'
        Assert-NativeSetup ($testState.stopped -notcontains 910003) 'Retry must not stop Node from another installation.'
    } finally {
        $testState.nodeLock.Dispose()
        $testState.nodeLock = $null
    }

    $progressJson = Join-Path $testRoot 'setup-progress.json'
    [IO.File]::WriteAllText($progressJson, '{"step":5,"status":"running","detail":"中文进度"}', (New-Object Text.UTF8Encoding($false)))
    $snapshot = Read-NativeSetupProgress $progressJson
    Assert-NativeSetup ($snapshot.step -eq 5 -and $snapshot.detail -eq '中文进度') 'Progress snapshots must retain their JSON fields and UTF-8 text.'

    $lockedProgress = [IO.File]::Open($progressJson, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)

    try {
        Assert-NativeSetup ($null -eq (Read-NativeSetupProgress $progressJson -AllowPending)) 'A transient writer lock must defer polling without reporting success.'
        $lockRejected = $false

        try { Read-NativeSetupProgress $progressJson | Out-Null } catch { $lockRejected = ($_.Exception.GetBaseException().HResult -band 0xffff) -in @(32, 33) }
        Assert-NativeSetup $lockRejected 'An unreadable final state must fail after bounded retries.'
    } finally {
        $lockedProgress.Dispose()
    }

    Assert-NativeSetup ((Read-NativeSetupProgress $progressJson).status -eq 'running') 'Progress must remain readable after the writer releases its lock.'

    $missingProgress = Join-Path $testRoot 'missing-progress.json'
    Assert-NativeSetup ($null -eq (Read-NativeSetupProgress $missingProgress -AllowPending)) 'The first poll may run before the writer creates its progress file.'
    $missingRejected = $false

    try { Read-NativeSetupProgress $missingProgress | Out-Null } catch { $missingRejected = $true }
    Assert-NativeSetup $missingRejected 'A missing final progress file must not be treated as success.'

    [IO.File]::WriteAllText($progressJson, '{invalid-json')
    $invalidRejected = $false

    try { Read-NativeSetupProgress $progressJson -AllowPending | Out-Null } catch { $invalidRejected = $true }
    Assert-NativeSetup $invalidRejected 'Invalid JSON must remain an explicit error, even during polling.'

    $lastPercent = 35

    foreach ($step in 0..6) {
        Write-NativeSetupProgress ([pscustomobject]@{ step = $step; detail = '测试步骤'; status = 'running' }) $testRoot
        $percent = [int](Get-Content -LiteralPath (Join-Path $testRoot 'coder-progress-value.txt') -Raw -Encoding Unicode)
        Assert-NativeSetup ($percent -ge $lastPercent -and $percent -lt 100) 'Setup phases must advance without completing before native registration.'
        $lastPercent = $percent
    }

    Assert-NativeSetup ((Get-Content -LiteralPath (Join-Path $testRoot 'coder-progress-detail.txt') -Raw -Encoding Unicode) -match '测试步骤 · \d\d:\d\d') 'Long-running phases must show their elapsed time.'

    foreach ($phase in @('preparing', 'stopping', 'removing', 'configuration')) {
        Write-NativeUninstallProgress ([pscustomobject]@{ status = $phase }) $testRoot
        $status = Get-Content -LiteralPath (Join-Path $testRoot 'coder-progress-status.txt') -Raw -Encoding Unicode
        $percent = [int](Get-Content -LiteralPath (Join-Path $testRoot 'coder-progress-value.txt') -Raw -Encoding Unicode)
        Assert-NativeSetup ($status -eq $phase -and $percent -lt 100) 'Native uninstall must expose each actual phase without reporting early completion.'
    }

    Write-NativeUninstallProgress ([pscustomobject]@{ status = 'failed' }) $testRoot
    Assert-NativeSetup ((Get-Content -LiteralPath (Join-Path $testRoot 'coder-progress-value.txt') -Raw -Encoding Unicode) -eq '85') 'A failed uninstall must preserve its last incomplete progress.'
    Write-NativeUninstallProgress ([pscustomobject]@{ status = 'completed' }) $testRoot
    Assert-NativeSetup ((Get-Content -LiteralPath (Join-Path $testRoot 'coder-progress-value.txt') -Raw -Encoding Unicode) -eq '100') 'Confirmed uninstall completion must reach 100 percent.'
} finally {
    if ($installLock) { [IO.File]::Delete($installLock) }
    if ($nodeFile -and (Test-Path -LiteralPath $nodeFile)) { Remove-Item -LiteralPath $nodeFile -Force }
    $nodeDirectory = Join-Path $testWorkspace 'runtime\node'
    if (Test-Path -LiteralPath $nodeDirectory) { Remove-Item -LiteralPath $nodeDirectory }
    foreach ($file in Get-ChildItem -LiteralPath $testRoot -File) { Remove-Item -LiteralPath $file.FullName -Force }
    $runtimeDirectory = Join-Path $testWorkspace 'runtime'
    if (Test-Path -LiteralPath $runtimeDirectory) { Remove-Item -LiteralPath $runtimeDirectory, $testWorkspace }
    Remove-Item -LiteralPath $testRoot
}

Write-Host 'Native installer boundary and process-isolation checks passed.'
