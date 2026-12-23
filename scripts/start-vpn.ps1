param(
    [Parameter(Mandatory = $true)]
    [string]$ClashPath,
    [string]$ShortcutPath = (Join-Path ([Environment]::GetFolderPath('Desktop')) 'VPN.lnk'),
    [int]$ProxyPort = 7890,
    [switch]$Desktop
)

$ErrorActionPreference = 'Stop'
$agentWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$logDirectory = Join-Path $agentWorkspace 'apps\pc-agent\dist\desktop-logs'
$proxyRegistry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'

New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null

# Record boot preparation without writing account credentials or proxy subscriptions.
function Write-VpnStartupLog {
    param([string]$Message)

    $line = [DateTime]::UtcNow.ToString('o') + ' ' + $Message

    Add-Content -LiteralPath (Join-Path $logDirectory 'vpn-startup.log') -Value $line -Encoding UTF8

    Write-Host $Message
}

# Accept only a listening port owned by the Clash for Windows core.
function Test-ClashProxyReady {
    $listeners = @(Get-NetTCPConnection -LocalPort $ProxyPort -State Listen -ErrorAction SilentlyContinue)
    $cores = @(Get-CimInstance Win32_Process -Filter "Name = 'clash-win64.exe'")

    foreach ($listener in $listeners) {
        if ($cores.ProcessId -contains $listener.OwningProcess) {
            return $true
        }
    }

    return $false
}

# Enable a fixed proxy state without a desktop shortcut or interactive Windows session.
function Enable-ClashSystemProxy {
    $proxyState = Get-ItemProperty -LiteralPath $proxyRegistry
    $expectedServer = '127.0.0.1:' + $ProxyPort

    if ($proxyState.ProxyEnable -eq 1 -and $proxyState.ProxyServer -eq $expectedServer) {
        return
    }

    if ($currentSession -gt 0 -and $proxyState.ProxyEnable -ne 1 -and (Test-Path -LiteralPath $ShortcutPath -PathType Leaf)) {
        Write-VpnStartupLog 'Enabling the system proxy using the desktop VPN shortcut.'

        $shortcutProcess = Start-Process -FilePath $ShortcutPath -WindowStyle Hidden -PassThru

        if (-not $shortcutProcess) {
            throw 'Could not track the VPN shortcut process. The toggle will not be repeated.'
        }

        if (-not $shortcutProcess.WaitForExit(30000)) {
            throw 'VPN shortcut did not finish within 30 seconds. Check the shortcut; the toggle will not be repeated.'
        }

        $shortcutProcess.Refresh()

        if ($shortcutProcess.ExitCode -ne 0) {
            throw ('VPN shortcut failed. Exit code: ' + $shortcutProcess.ExitCode)
        }
    }
    else {
        $proxyTool = Join-Path (Split-Path -Parent $ClashPath) 'resources\static\files\win\common\sysproxy.exe'

        if (-not (Test-Path -LiteralPath $proxyTool -PathType Leaf)) {
            throw 'Clash system proxy tool was not found. Repair the Clash installation or configure AGENT_VPN_SHORTCUT.'
        }

        Write-VpnStartupLog 'Enabling the system proxy using the bundled Clash tool; no desktop shortcut is required.'

        # Set DIRECT | PROXY and the server explicitly; omitted bypass/PAC values are preserved.
        $proxyProcess = Start-Process -FilePath $proxyTool -ArgumentList @('set', '3', $expectedServer) -WindowStyle Hidden -Wait -PassThru

        if (-not $proxyProcess -or $proxyProcess.ExitCode -ne 0) {
            throw ('Clash system proxy tool failed. Exit code: ' + $proxyProcess.ExitCode)
        }
    }

    $proxyState = Get-ItemProperty -LiteralPath $proxyRegistry

    if ($proxyState.ProxyEnable -ne 1 -or $proxyState.ProxyServer -ne $expectedServer) {
        throw 'The system proxy is not enabled for the expected Clash port. No proxy toggle will be repeated.'
    }
}

try {
    if (-not [IO.Path]::IsPathRooted($ClashPath) -or -not (Test-Path -LiteralPath $ClashPath -PathType Leaf)) {
        throw 'Clash for Windows executable was not found. Check AGENT_CLASH_PATH.'
    }

    if ($ProxyPort -lt 1 -or $ProxyPort -gt 65535) {
        throw 'AGENT_CLASH_PROXY_PORT must be a valid TCP port.'
    }

    $clashProcesses = @(Get-CimInstance Win32_Process -Filter "Name = 'Clash for Windows.exe'")
    $startedClash = $null
    $currentSession = (Get-Process -Id $PID).SessionId

    if ($Desktop) {
        if ($currentSession -eq 0) {
            throw 'Clash desktop startup requires an interactive Windows session.'
        }

        if ($clashProcesses.Count -gt 0 -and -not ($clashProcesses.SessionId -contains $currentSession)) {
            throw 'Clash is still running in another Windows session. Complete the desktop handoff first.'
        }

        $clashProcesses = @($clashProcesses | Where-Object { $_.SessionId -eq $currentSession })
    }

    if ($clashProcesses.Count -eq 0) {
        Write-VpnStartupLog ('Starting Clash for Windows in session ' + $currentSession + '.')

        # Create Clash without inheriting a launcher console; its GUI remains available.
        $clashStartInfo = New-Object Diagnostics.ProcessStartInfo
        $clashStartInfo.FileName = $ClashPath
        $clashStartInfo.WorkingDirectory = Split-Path -Parent $ClashPath
        $clashStartInfo.UseShellExecute = $false
        $clashStartInfo.CreateNoWindow = $true
        $clashStartInfo.WindowStyle = if ($Desktop) { [Diagnostics.ProcessWindowStyle]::Normal } else { [Diagnostics.ProcessWindowStyle]::Hidden }

        $startedClash = [Diagnostics.Process]::Start($clashStartInfo)
    }

    $coreDeadline = [DateTime]::UtcNow.AddSeconds(45)

    while (-not (Test-ClashProxyReady)) {
        if ($startedClash) {
            $startedClash.Refresh()

            if ($startedClash.HasExited -and $startedClash.ExitCode -ne 0) {
                throw ('Clash for Windows exited during startup. Exit code: ' + $startedClash.ExitCode)
            }
        }

        if ([DateTime]::UtcNow -ge $coreDeadline) {
            throw ('Clash proxy did not become ready on port ' + $ProxyPort + '.')
        }

        Start-Sleep -Milliseconds 500
    }

    Write-VpnStartupLog ('Clash proxy core is ready on port ' + $ProxyPort + '.')

    Enable-ClashSystemProxy

    Write-VpnStartupLog ('VPN system proxy is enabled in Windows session ' + $currentSession + '.')
}
catch {
    Write-VpnStartupLog ('VPN startup failed: ' + $_.Exception.Message)

    throw
}
