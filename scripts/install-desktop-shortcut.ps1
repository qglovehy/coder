param(
    [string]$Workspace = ([IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))),
    [string]$Desktop = ([Environment]::GetFolderPath('Desktop'))
)

$ErrorActionPreference = 'Stop'
$Workspace = [IO.Path]::GetFullPath($Workspace)
$launcher = Join-Path $Workspace 'Start-CodeR.vbs'
$sourceIconPath = Join-Path $Workspace 'scripts\assets\coder-logo.ico'

if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) { throw '缺少 CodeR 桌面启动入口。' }

if (-not (Test-Path -LiteralPath $sourceIconPath -PathType Leaf)) { throw '缺少 CodeR 桌面图标。' }

# 按图标内容生成独立路径，避免 Windows 沿用升级前的透明图标缓存。
$iconVersion = (Get-FileHash -LiteralPath $sourceIconPath -Algorithm SHA256).Hash.Substring(0, 16).ToLowerInvariant()
$iconPath = Join-Path (Split-Path -Parent $sourceIconPath) ('coder-desktop-' + $iconVersion + '.ico')
Copy-Item -LiteralPath $sourceIconPath -Destination $iconPath -Force

$shortcutPath = Join-Path $Desktop 'CodeR.lnk'
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
# 直接以项目入口为目标，使“打开文件所在位置”进入实际安装目录。
$shortcut.TargetPath = $launcher
$shortcut.Arguments = '--open'
$shortcut.WorkingDirectory = $Workspace
$shortcut.IconLocation = $iconPath + ',0'
$shortcut.Description = '启动 CodeR，自动准备本机环境并打开网页。'
$shortcut.WindowStyle = 7
$shortcut.Save()
Write-Host ('已创建桌面快捷方式：' + $shortcutPath)
