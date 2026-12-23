[CmdletBinding()]
param(
    [string]$OutputDirectory,
    [switch]$WindowsOnly,
    [switch]$IncludeWindowsZip,
    [switch]$SkipLinux,
    [switch]$PrepareRuntimes,
    [string]$CodexVersion
)

$ErrorActionPreference = 'Stop'
$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$directory = $env:CODER_CONFIG_DIR

if (-not $directory) { $directory = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.coder' }
. (Join-Path $PSScriptRoot 'setup-runtime.ps1')
$node = Resolve-SetupNode $directory -Workspace $workspace
$env:PATH = (Split-Path -Parent $node) + ';' + $env:PATH
$arguments = @((Join-Path $PSScriptRoot 'pack-release.mjs'))


if ($OutputDirectory) { $arguments += @('--output-directory', $OutputDirectory) }

if ($WindowsOnly) { $arguments += '--windows-only' }

if ($IncludeWindowsZip) { $arguments += '--include-windows-zip' }

if ($SkipLinux) { $arguments += '--skip-linux' }

if ($PrepareRuntimes) { $arguments += '--prepare-runtimes' }

if ($CodexVersion) { $arguments += @('--codex-version', $CodexVersion) }

& $node @arguments
exit $LASTEXITCODE
