param(
    [string]$HBuilderXPath = 'D:\HBuilderX',
    [string]$NodePath = 'node',
    [string]$Desktop = [Environment]::GetFolderPath('Desktop')
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$packWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$packScript = Join-Path $PSScriptRoot 'pack-mobile-cloud.ps1'
$hbuilderExecutable = Join-Path $HBuilderXPath 'HBuilderX.exe'
$configurationPath = & $NodePath (Join-Path $packWorkspace 'config\local.mjs') mobile-pack

if ($LASTEXITCODE -ne 0) {
    throw '无法读取 Android 打包配置位置。'
}

foreach ($requiredFile in @($packScript, $hbuilderExecutable, $configurationPath)) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        throw ('找不到快捷方式所需文件：' + $requiredFile)
    }
}

$desktopPath = [IO.Path]::GetFullPath($Desktop)
$shortcutPath = Join-Path $desktopPath 'HBuilderX 打包 mobile（云端证书·无渠道）.lnk'
$shortcutShell = New-Object -ComObject WScript.Shell
$shortcut = $shortcutShell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shortcut.Arguments = '-NoProfile -NoExit -ExecutionPolicy Bypass -File "' + $packScript + '" -HBuilderXPath "' + $HBuilderXPath + '" -NodePath "' + $NodePath + '"'
$shortcut.WorkingDirectory = $packWorkspace
$shortcut.IconLocation = $hbuilderExecutable + ',0'
$shortcut.Description = '使用 HBuilderX 在线打包 mobile：Android 云端证书，渠道包无；成功后 APK 自动保存到桌面。'
$shortcut.WindowStyle = 1

$shortcut.Save()

# 只清理旧名称下由本脚本生成的同一快捷方式，避免桌面出现重复入口。
$previousShortcutPath = Join-Path $desktopPath 'CodeR 云打包（无渠道）.lnk'

if (Test-Path -LiteralPath $previousShortcutPath -PathType Leaf) {
    $previousShortcut = $shortcutShell.CreateShortcut($previousShortcutPath)

    if ($previousShortcut.TargetPath -eq $shortcut.TargetPath -and $previousShortcut.Arguments -eq $shortcut.Arguments) {
        Remove-Item -LiteralPath $previousShortcutPath
    }
}

Write-Output ('已创建：' + $shortcutPath)
