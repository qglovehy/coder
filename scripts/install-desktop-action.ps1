param(
    [string]$UserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value,
    [string]$ConfigDirectory
)

$ErrorActionPreference = 'Stop'

if (-not $ConfigDirectory) {
    $ConfigDirectory = $env:CODER_CONFIG_DIR

    if (-not $ConfigDirectory) {
        $ConfigDirectory = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.coder'
    }
}

. (Join-Path $PSScriptRoot 'setup-runtime.ps1')
$ConfigDirectory = Resolve-SetupDataDirectory $ConfigDirectory
New-Item -ItemType Directory -Path $ConfigDirectory -Force | Out-Null
$helperPath = Join-Path $ConfigDirectory 'desktop-action.ps1'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'desktop-action.ps1') -Destination $helperPath -Force
$launcherPath = Join-Path $ConfigDirectory 'desktop-action.vbs'
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'desktop-action.vbs') -Destination $launcherPath -Force
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'select-directory.ps1') -Destination (Join-Path $ConfigDirectory 'select-directory.ps1') -Force
. (Join-Path $PSScriptRoot 'select-directory.ps1')
try {
    Initialize-CodeRDirectoryDialog -ConfigDirectory $ConfigDirectory -PrepareOnly
} catch {
    Write-Warning '目录选择器预加载失败，首次打开时会重新准备。'
}
$scriptHostPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
$action = New-ScheduledTaskAction -Execute $scriptHostPath -Argument ('//B //NoLogo "' + $launcherPath + '"') -WorkingDirectory $ConfigDirectory
$principal = New-ScheduledTaskPrincipal -UserId $UserSid -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 6) -MultipleInstances Queue -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$task = New-ScheduledTask -Action $action -Principal $principal -Settings $settings
Register-ScheduledTask -TaskName ('CodeR Desktop Action ' + $UserSid) -InputObject $task -Force | Out-Null
Write-Output 'CodeR desktop action registered with normal interactive user permissions.'
