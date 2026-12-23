$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot '..\start-vpn.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$parseErrors)

if ($parseErrors.Count -gt 0) {
    throw ($parseErrors | Out-String)
}

# Load only the proxy-state helper; tests never modify a real proxy, process or Windows task.
$helper = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Enable-ClashSystemProxy' }, $true)
. ([scriptblock]::Create($helper.Extent.Text))

# Verify Condition and report the failed behavior using Message.
function Assert-VpnCheck {
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) {
        throw $Message
    }
}

# Run Action and confirm its failure includes Message.
function Assert-VpnFailure {
    param([scriptblock]$Action, [string]$Message)

    try {
        & $Action
    }
    catch {
        Assert-VpnCheck ($_.Exception.Message.Contains($Message)) ('Unexpected failure: ' + $_.Exception.Message)

        return
    }

    throw ('Expected failure was not reported: ' + $Message)
}

$ClashPath = 'D:\Fixture\Clash for Windows\Clash for Windows.exe'
$ShortcutPath = 'D:\Fixture\Desktop\VPN.lnk'
$ProxyPort = 7890
$currentSession = 0
$proxyRegistry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
$script:proxyState = [pscustomobject]@{ ProxyEnable = 0; ProxyServer = '127.0.0.1:7890' }
$script:shortcutExists = $false
$script:toolExists = $true
$script:toolExitCode = 0
$script:applyState = $true
$script:launches = @()

# Return only the fixture registry state for LiteralPath.
function Get-ItemProperty {
    param([string]$LiteralPath)

    Assert-VpnCheck ($LiteralPath -eq $proxyRegistry) 'Only the current Windows user proxy may be read.'

    return $script:proxyState
}

# Report the availability of the requested fixture LiteralPath and PathType.
function Test-Path {
    param([string]$LiteralPath, [string]$PathType)

    Assert-VpnCheck ($PathType -eq 'Leaf') 'Startup must require an actual shortcut or tool file.'

    if ($LiteralPath -eq $ShortcutPath) {
        return $script:shortcutExists
    }

    Assert-VpnCheck ($LiteralPath -eq 'D:\Fixture\Clash for Windows\resources\static\files\win\common\sysproxy.exe') 'Use only the configured Clash installation tool.'

    return $script:toolExists
}

# Ignore fixture Message instead of writing a startup log.
function Write-VpnStartupLog {
    param([string]$Message)
}

# Capture FilePath, ArgumentList, WindowStyle, Wait and PassThru without creating a process.
function Start-Process {
    param([string]$FilePath, [string[]]$ArgumentList, [string]$WindowStyle, [switch]$Wait, [switch]$PassThru)

    $script:launches += [pscustomobject]@{
        FilePath = $FilePath
        Arguments = $ArgumentList
        WindowStyle = $WindowStyle
        Wait = $Wait.IsPresent
        PassThru = $PassThru.IsPresent
    }

    if ($script:toolExitCode -eq 0 -and $script:applyState) {
        $script:proxyState.ProxyEnable = 1
        $script:proxyState.ProxyServer = '127.0.0.1:7890'
    }

    return [pscustomobject]@{ ExitCode = $script:toolExitCode }
}

Enable-ClashSystemProxy

Assert-VpnCheck ($script:launches.Count -eq 1) 'A missing desktop shortcut must not prevent session-0 startup.'
Assert-VpnCheck ($script:launches[0].FilePath.EndsWith('\sysproxy.exe')) 'Use the bundled native tool when the shortcut is absent.'
Assert-VpnCheck (($script:launches[0].Arguments -join ' ') -eq 'set 3 127.0.0.1:7890') 'Set the proxy explicitly and preserve bypass rules; never toggle it.'
Assert-VpnCheck ($script:launches[0].WindowStyle -eq 'Hidden' -and $script:launches[0].Wait -and $script:launches[0].PassThru) 'Run hidden and check the tool exit code.'

Enable-ClashSystemProxy

Assert-VpnCheck ($script:launches.Count -eq 1) 'An already enabled matching proxy must not be modified.'
$script:proxyState.ProxyEnable = 0
$script:shortcutExists = $true

Enable-ClashSystemProxy

Assert-VpnCheck ($script:launches.Count -eq 2 -and $script:launches[1].FilePath.EndsWith('\sysproxy.exe')) 'A boot task must not use an interactive shortcut even when it exists.'
$currentSession = 1
$script:proxyState.ProxyEnable = 0
$script:shortcutExists = $false

Enable-ClashSystemProxy

Assert-VpnCheck ($script:launches.Count -eq 3) 'Interactive logon must also recover when the shortcut was removed.'
$script:proxyState.ProxyServer = '127.0.0.1:9999'

Enable-ClashSystemProxy

Assert-VpnCheck ($script:launches.Count -eq 4) 'An enabled proxy at the wrong port must be corrected explicitly.'
$script:proxyState.ProxyEnable = 0
$script:toolExists = $false

Assert-VpnFailure { Enable-ClashSystemProxy } 'tool was not found'

Assert-VpnCheck ($script:launches.Count -eq 4) 'A missing native tool must fail before starting another process.'
$script:toolExists = $true
$script:toolExitCode = 3

Assert-VpnFailure { Enable-ClashSystemProxy } 'Exit code: 3'

Assert-VpnCheck ($script:launches.Count -eq 5) 'A failed native command must not be retried or toggled.'
$script:toolExitCode = 0
$script:applyState = $false

Assert-VpnFailure { Enable-ClashSystemProxy } 'not enabled for the expected Clash port'

Assert-VpnCheck ($script:launches.Count -eq 6) 'A successful exit code must still be followed by actual proxy-state verification.'

Write-Output 'VPN startup checks passed: session-0 enablement, missing shortcuts, proxy reuse, port correction, native errors and final-state verification.'
