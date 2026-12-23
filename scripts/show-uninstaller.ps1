$ErrorActionPreference = 'Stop'
$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$node = Join-Path $workspace 'runtime\node\node.exe'

try {
    if (-not (Test-Path -LiteralPath $node -PathType Leaf)) {
        $existing = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1

        if (-not $existing) { throw '缺少包内 Node，请重新完整解压 CodeR 安装包。' }
        $node = $existing.Source
    }
    Set-Location -LiteralPath ([IO.Path]::GetTempPath())
    & $node (Join-Path $workspace 'scripts\uninstall.mjs')

    if ($LASTEXITCODE -ne 0) { throw '卸载界面未能启动，请重新完整解压安装包后重试。' }
} catch {
    Add-Type -AssemblyName System.Windows.Forms
    [void][Windows.Forms.MessageBox]::Show($_.Exception.Message, 'CodeR 卸载失败', 'OK', 'Error')
    exit 1
}
