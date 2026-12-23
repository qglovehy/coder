$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '..\start-mobile-chrome.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($source, [ref]$tokens, [ref]$errors)

if ($errors.Count -gt 0) { throw ($errors | Out-String) }

foreach ($name in @('Open-MobileDebugWindow', 'Test-RecordedMobileProcess', 'Test-ReusableMobileProcess', 'Get-MobileDebugProcess', 'Select-MobileDebugPort')) {
    $definition = $ast.Find({ param($item) $item -is [Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -eq $name }, $true)
    . ([scriptblock]::Create($definition.Extent.Text))
}

$logDirectory = Join-Path ([IO.Path]::GetTempPath()) ('coder-web-start-test-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($logDirectory) | Out-Null
$mobileWorkspace = 'D:\Fixture\apps\mobile'
$uniCliCandidates = @('D:\Fixture\node_modules\@dcloudio\vite-plugin-uni\bin\uni.js')
$ReuseExisting = $true
$Stop = $false
$started = [DateTime]::UtcNow
$script:fixtureStartTime = $started
$script:fixtureOwner = [pscustomobject]@{ ProcessId = 123; Name = 'node.exe'; CommandLine = $null }
$script:availableFrom = 0

# Return only the simulated TCP owner; never inspect or modify a live listener.
function Get-NetTCPConnection {
    [CmdletBinding()]
    param([int]$LocalPort, [string]$State)

    if ($script:availableFrom -gt 0 -and $LocalPort -ge $script:availableFrom) { return @() }

    return [pscustomobject]@{ OwningProcess = 123 }
}

# Return the simulated session-zero process whose command line is unavailable.
function Get-CimInstance {
    param([string]$ClassName, [string]$Filter)

    return $script:fixtureOwner
}

# Supply the process creation time so stale PID reuse can be tested without real processes.
function Get-Process {
    [CmdletBinding()]
    param([int]$Id)

    return [pscustomobject]@{ StartTime = $script:fixtureStartTime }
}

# Assert Condition using Message while retaining all host startup settings.
function Assert-WebStartup {
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) { throw $Message }
}

try {
    $record = @{ pid = 123; startedUtc = $started.ToString('o'); workspace = $mobileWorkspace; cli = $uniCliCandidates[0] }

    # Save only the isolated launch record used by the extracted verification functions.
    function Write-FixtureRecord {
        [IO.File]::WriteAllText((Join-Path $logDirectory 'server.json'), ($record | ConvertTo-Json -Compress))
    }

    Write-FixtureRecord

    Assert-WebStartup ((Get-MobileDebugProcess).ProcessId -eq 123) 'Verified session-zero server must be reused without a command line.'
    $ReuseExisting = $false
    Assert-WebStartup ((Get-MobileDebugProcess).ProcessId -eq 123) 'A normal debug launch must also reuse its own recorded web server.'
    $ReuseExisting = $true
    $script:fixtureStartTime = $null
    $script:fixtureOwner | Add-Member -NotePropertyName CreationDate -NotePropertyValue ($started.AddTicks(-($started.Ticks % 10)))

    Assert-WebStartup ((Get-MobileDebugProcess).ProcessId -eq 123) 'CIM creation time must verify elevated services when StartTime is inaccessible, allowing only sub-microsecond truncation.'
    $script:fixtureOwner.CreationDate = $started.AddTicks(-10)

    Assert-WebStartup (-not (Test-RecordedMobileProcess $script:fixtureOwner)) 'Different creation times must not match a recycled PID.'
    $script:fixtureOwner.CreationDate = $started
    $record.startedUtc = $started.AddMinutes(-1).ToString('o')
    Write-FixtureRecord

    Assert-WebStartup (-not (Test-RecordedMobileProcess $script:fixtureOwner)) 'Stale PID creation time must be rejected.'
    $record.startedUtc = $started.ToString('o')
    $record.workspace = 'D:\AnotherProject'
    Write-FixtureRecord

    Assert-WebStartup (-not (Test-RecordedMobileProcess $script:fixtureOwner)) 'Another workspace must be rejected.'
    $record.workspace = $mobileWorkspace
    $record.pid = 456
    Write-FixtureRecord

    Assert-WebStartup (-not (Test-RecordedMobileProcess $script:fixtureOwner)) 'Launch record must identify the real TCP owner.'
    $record.pid = 123
    Write-FixtureRecord
    $script:fixtureOwner.CreationDate = $null

    Assert-WebStartup (-not (Test-RecordedMobileProcess $script:fixtureOwner)) 'Missing creation time must never prove ownership.'
    $script:fixtureOwner.CreationDate = $started
    $Stop = $true

    Assert-WebStartup (-not (Test-RecordedMobileProcess $script:fixtureOwner)) 'Recorded ownership must not expand permission to stop an uninspectable process.'
    $AllowRecordedStop = $true
    Assert-WebStartup ((Get-MobileDebugProcess).ProcessId -eq 123) 'Source debug stop can use its own matching launch record.'
    $AllowRecordedStop = $false
    $Stop = $false
    $Restart = $true
    Assert-WebStartup ((Get-MobileDebugProcess).ProcessId -eq 123) 'Restart must replace the recorded source debug web server.'
    $record.pid = 456
    Write-FixtureRecord
    $script:fixtureOwner.CommandLine = $uniCliCandidates[0] + ' -p h5'
    $script:availableFrom = 9007
    $selection = Select-MobileDebugPort 9006
    Assert-WebStartup ($selection.Port -eq 9007 -and $null -eq $selection.Process) 'Restart must leave a separately launched development server alone, even in the same workspace.'
    $Restart = $false
    $script:fixtureOwner = [pscustomobject]@{ ProcessId = 123; Name = 'other.exe'; CommandLine = 'another-application' }
    $script:availableFrom = 9008
    $selection = Select-MobileDebugPort 9006

    Assert-WebStartup ($selection.Port -eq 9008 -and $null -eq $selection.Process) 'Consecutive occupied ports must advance to 9008 without stopping any process.'
    $Stop = $true
    $rejectedStop = $false

    try { Select-MobileDebugPort 9006 | Out-Null } catch { $rejectedStop = $true }

    Assert-WebStartup $rejectedStop 'Stop must never scan for another application to terminate.'
    $Stop = $false

    Assert-WebStartup ((Select-MobileDebugPort 9008).Port -eq 9008) 'Saved free ports must be reused.'
    $savedConfig = $env:CODER_CONFIG_DIR
    try {
        $env:CODER_CONFIG_DIR = Join-Path $logDirectory 'Debug Profile'
        [IO.Directory]::CreateDirectory($env:CODER_CONFIG_DIR) | Out-Null
        $node = (Get-Command node.exe).Source
        $url = 'http://127.0.0.1:9012/#/pages/workspace/index'
        $scripts = Split-Path -Parent $PSScriptRoot
        function Start-Process {
            param($FilePath, $ArgumentList, $ErrorAction)
            $script:opened = $ArgumentList -join ' '
        }
        Open-MobileDebugWindow $node $node $url $scripts
        Assert-WebStartup ($script:opened -eq ('--new-window ' + $url)) 'Default should open Chrome normally.'
        [IO.File]::WriteAllText((Join-Path $env:CODER_CONFIG_DIR 'desktop-mode.flag'), '')
        Open-MobileDebugWindow $node $node $url $scripts
        $profile = Join-Path $env:CODER_CONFIG_DIR 'Desktop\DebugChrome'
        $expected = '^--app=' + [regex]::Escape($url) + ' --window-size=\d+,\d+ --window-position=-?\d+,-?\d+ '
        $expected += [regex]::Escape('"--user-data-dir=' + $profile + '" --no-first-run --no-default-browser-check --disable-background-mode') + '$'
        Assert-WebStartup ($script:opened -match $expected) 'Desktop mode should open the selected debug port with initial window bounds.'
        $script:closedProfile = $null
        function Close-MobileDebugWindow {
            param($Chrome, $ProfileArg)
            Assert-WebStartup ($null -eq $script:opened) 'Restart must close the old desktop window before opening the new one.'
            $script:closedProfile = $ProfileArg
        }
        $script:opened = $null
        Open-MobileDebugWindow $node $node $url $scripts -ReplaceWindow
        Assert-WebStartup ($script:closedProfile -eq ('--user-data-dir=' + $profile)) 'Restart must target only the debug profile.'
        $expectedWindow = '^--app=' + [regex]::Escape($url) + '( --window-size=\d+,\d+ --window-position=-?\d+,-?\d+)? '
        $expectedWindow += [regex]::Escape('"--user-data-dir=' + $profile + '" --no-first-run --no-default-browser-check --disable-background-mode') + '$'
        Assert-WebStartup ($script:opened -match $expectedWindow) 'Restart must reopen standalone Chrome with the same debug profile.'
    } finally {
        $env:CODER_CONFIG_DIR = $savedConfig
    }
    Write-Output 'Web startup tests passed; no real service or startup setting was changed.'
} finally {
    $boundary = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'

    if (-not ([IO.Path]::GetFullPath($logDirectory)).StartsWith($boundary, [StringComparison]::OrdinalIgnoreCase) -or (Split-Path -Leaf $logDirectory) -notlike 'coder-web-start-test-*') { throw 'Refusing cleanup outside the test directory.' }

    Remove-Item -LiteralPath $logDirectory -Recurse -Force
}
