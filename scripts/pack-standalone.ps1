param(
    [ValidateSet('release')][string]$Flavor = 'release',
    [string]$OutputDirectory,
    [switch]$WindowsOnly
)

$ErrorActionPreference = 'Stop'
$standaloneWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$standalonePrivate = $env:CODER_CONFIG_DIR

if (-not $standalonePrivate) { $standalonePrivate = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.coder' }
. (Join-Path $PSScriptRoot 'setup-runtime.ps1')
$standaloneNode = Resolve-SetupNode $standalonePrivate -Workspace $standaloneWorkspace
$standaloneArguments = @((Join-Path $PSScriptRoot 'pack-standalone.mjs'), '--flavor', $Flavor)


if ($OutputDirectory) { $standaloneArguments += @('--output-directory', $OutputDirectory) }

if ($WindowsOnly) { $standaloneArguments += '--windows-only' }

& $standaloneNode @standaloneArguments
exit $LASTEXITCODE
