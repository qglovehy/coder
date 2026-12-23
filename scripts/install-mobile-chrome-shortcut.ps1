param(
    [Parameter(Mandatory = $true)]
    [string]$NodePath,

    [Parameter(Mandatory = $true)]
    [string]$ChromePath
)

$ErrorActionPreference = 'Stop'
$launchScript = Join-Path $PSScriptRoot 'start-mobile-chrome.ps1'
$iconPath = Join-Path $PSScriptRoot 'assets\mobile-chrome-debug.ico'

foreach ($requiredFile in @($NodePath, $ChromePath, $launchScript, $iconPath)) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        throw ('找不到快捷方式所需文件：' + $requiredFile)
    }
}

$shortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) 'mobile Chrome 调试.lnk'
$shortcutShell = New-Object -ComObject WScript.Shell
$shortcut = $shortcutShell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $launchScript + '" -NodePath "' + $NodePath + '" -ChromePath "' + $ChromePath + '"'
$shortcut.WorkingDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\apps\mobile'))
$shortcut.IconLocation = $iconPath + ',0'
$shortcut.Description = '后台启动 mobile H5，成功后关闭启动窗口，自动打开 Chrome 网页。'
$shortcut.WindowStyle = 1
$shortcut.Save()

Write-Output ('已创建：' + $shortcutPath)

$stopShortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) '停止 mobile 调试.lnk'
$stopShortcut = $shortcutShell.CreateShortcut($stopShortcutPath)
$stopShortcut.TargetPath = $shortcut.TargetPath
$stopShortcut.Arguments = $shortcut.Arguments + ' -Stop'
$stopShortcut.WorkingDirectory = $shortcut.WorkingDirectory
$stopShortcut.IconLocation = $iconPath + ',0'
$stopShortcut.Description = '停止当前项目的 mobile H5 调试服务。'
$stopShortcut.WindowStyle = 1
$stopShortcut.Save()

Write-Output ('已创建：' + $stopShortcutPath)
