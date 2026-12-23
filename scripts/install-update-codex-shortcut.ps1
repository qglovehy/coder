param(
    [Parameter(Mandatory = $true)]
    [string]$NodePath
)

$ErrorActionPreference = 'Stop'
$agentWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$updateScript = Join-Path $PSScriptRoot 'update-codex-cli.ps1'
$iconPath = Join-Path $PSScriptRoot 'assets\update-codex-cli.ico'

foreach ($requiredFile in @($NodePath, $updateScript, $iconPath)) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        throw ('找不到快捷方式所需文件：' + $requiredFile)
    }
}

$shortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) '更新 Codex CLI.lnk'
$shortcutShell = New-Object -ComObject WScript.Shell
$shortcut = $shortcutShell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $updateScript + '" -NodePath "' + $NodePath + '"'
$shortcut.WorkingDirectory = $agentWorkspace
$shortcut.IconLocation = $iconPath + ',0'
$shortcut.Description = '下载官方稳定版 Codex CLI，校验后切换独立 CLI 并重启电脑代理。'
$shortcut.WindowStyle = 1

$shortcut.Save()

Write-Output ('已创建：' + $shortcutPath)
