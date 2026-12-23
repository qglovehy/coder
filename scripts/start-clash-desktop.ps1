param(
    [Parameter(Mandatory = $true)]
    [string]$NodePath
)

$ErrorActionPreference = 'Stop'
$agentWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$configurationText = & $NodePath --import ([Uri](Join-Path $agentWorkspace 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri (Join-Path $PSScriptRoot 'account-shortcut-config.mjs') $agentWorkspace

if ($LASTEXITCODE -ne 0) {
    throw 'Could not read the Clash desktop configuration.'
}

$configuration = $configurationText | ConvertFrom-Json

if (-not $configuration.vpn.enabled) {
    return
}

$vpnParameters = @{
    ClashPath = $configuration.vpn.clashPath
    ProxyPort = $configuration.vpn.port
    Desktop = $true
}

if ($configuration.vpn.shortcutPath) {
    $vpnParameters.ShortcutPath = $configuration.vpn.shortcutPath
}

& (Join-Path $PSScriptRoot 'start-vpn.ps1') @vpnParameters
