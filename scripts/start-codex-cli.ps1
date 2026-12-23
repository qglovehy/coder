param(
    [Parameter(Mandatory = $true)]
    [string]$NodePath,
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$CodexArguments
)

$ErrorActionPreference = 'Stop'
$agentWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$configurationText = & $NodePath --import ([Uri](Join-Path $agentWorkspace 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri (Join-Path $PSScriptRoot 'account-shortcut-config.mjs') $agentWorkspace

if ($LASTEXITCODE -ne 0) {
    throw 'Could not read the isolated CLI configuration.'
}

$configuration = $configurationText | ConvertFrom-Json
$env:CODEX_HOME = $configuration.codexHome
$env:CODER_CODEX_HOME = $configuration.codexHome

& $configuration.codex --config 'cli_auth_credentials_store="file"' @CodexArguments

exit $LASTEXITCODE
