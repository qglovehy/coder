param(
    [Parameter(Mandatory = $true)]
    [string]$NodePath
)

$ErrorActionPreference = 'Stop'
$agentWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$startScript = Join-Path $PSScriptRoot 'start-agent.ps1'
$iconPath = Join-Path $PSScriptRoot 'assets\restart-pc-agent.ico'

foreach ($requiredFile in @($NodePath, $startScript, $iconPath)) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        throw ('找不到快捷方式所需文件：' + $requiredFile)
    }
}

$shortcutPath = Join-Path ([Environment]::GetFolderPath('Desktop')) '重启 PC Agent.lnk'
$shortcutShell = New-Object -ComObject WScript.Shell
$shortcut = $shortcutShell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shortcut.Arguments = '-NoProfile -NoExit -ExecutionPolicy Bypass -File "' + $startScript + '" -NodePath "' + $NodePath + '" -Restart'
$shortcut.WorkingDirectory = $agentWorkspace
$shortcut.IconLocation = $iconPath + ',0'
$shortcut.Description = '重启本项目的电脑代理，复用当前 Codex 登录状态。窗口显示重启结果。'
$shortcut.WindowStyle = 1

$shortcut.Save()

Write-Output ('已创建：' + $shortcutPath)
