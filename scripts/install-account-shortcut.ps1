param(
    [Parameter(Mandatory = $true)]
    [string]$NodePath
)

$ErrorActionPreference = 'Stop'
$agentWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$loginScript = Join-Path $PSScriptRoot 'switch-codex-account.ps1'
$iconPath = Join-Path $PSScriptRoot 'assets\switch-codex-account.ico'

foreach ($requiredFile in @($NodePath, $loginScript, $iconPath)) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        throw ('找不到快捷方式所需文件：' + $requiredFile)
    }
}
$shortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) '切换 Codex 账号.lnk'
$shortcutShell = New-Object -ComObject WScript.Shell
$shortcut = $shortcutShell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shortcut.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $loginScript + '" -NodePath "' + $NodePath + '"'
$shortcut.WorkingDirectory = $agentWorkspace
$shortcut.IconLocation = $iconPath + ',0'
$shortcut.Description = '退出 Codex 账号，网页重新登录；登录成功后重启电脑代理。'
$shortcut.WindowStyle = 1

$shortcut.Save()

$cliScript = Join-Path $PSScriptRoot 'start-codex-cli.ps1'
$cliIconPath = Join-Path $PSScriptRoot 'assets\codex-cli.ico'

if (-not (Test-Path -LiteralPath $cliIconPath -PathType Leaf)) {
    throw ('找不到 CLI 图标，请先运行 node scripts/create-account-shortcut.mjs：' + $cliIconPath)
}

$cliShortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Codex CLI 独立账号.lnk'
$cliShortcut = $shortcutShell.CreateShortcut($cliShortcutPath)
$cliShortcut.TargetPath = $shortcut.TargetPath
$cliShortcut.Arguments = '-NoProfile -NoExit -ExecutionPolicy Bypass -File "' + $cliScript + '" -NodePath "' + $NodePath + '"'
$cliShortcut.WorkingDirectory = $agentWorkspace
$cliShortcut.IconLocation = $cliIconPath + ',0'
$cliShortcut.Description = '使用与电脑代理相同的独立 Codex CLI 账号和历史。'
$cliShortcut.WindowStyle = 1

$cliShortcut.Save()

Write-Output ('已创建：' + $cliShortcutPath)

Write-Output ('已创建：' + $shortcutPath)
