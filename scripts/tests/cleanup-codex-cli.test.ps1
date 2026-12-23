$ErrorActionPreference = 'Stop'
$cleanupScript = Join-Path $PSScriptRoot '..\cleanup-codex-cli.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($cleanupScript, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count -gt 0) { throw ($parseErrors | Out-String) }
. $cleanupScript

# 验证清理结果；Condition 为判断结果，Message 为失败提示。
function Assert-CleanupCheck {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw $Message }
}

# 创建测试包；Directory 为包目录，Version 为模拟 CLI 版本。
function New-FixtureCodexPackage {
    param([string]$Directory, [string]$Version)
    New-Item -ItemType Directory -Path (Join-Path $Directory 'bin') -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $Directory 'package.json'), ('{"name":"@openai/codex","version":"' + $Version + '","bin":{"codex":"bin/codex.js"}}'))
    [IO.File]::WriteAllText((Join-Path $Directory 'bin\codex.js'), '// fixture')
}

$fixtureRoot = [IO.Path]::GetFullPath((Join-Path $env:TEMP ('codex-cli-cleanup-test-' + [Guid]::NewGuid().ToString('N'))))
$workspace = Join-Path $fixtureRoot 'workspace'
$managedRoot = Join-Path $workspace 'apps\pc-agent\dist\codex-cli'
$activeDirectory = Join-Path $managedRoot ('0.160.1-' + ('a' * 32))
$oldDirectory = Join-Path $managedRoot ('0.159.3-' + ('b' * 32))
$unknownDirectory = Join-Path $managedRoot 'user-files'
$globalPrefix = Join-Path $fixtureRoot 'global'
$globalPackage = Join-Path $globalPrefix 'node_modules\@openai\codex'
$activeBinary = Join-Path $activeDirectory 'codex.exe'
$nodeExecutable = (Get-Command node.exe).Source
$npmEntry = Join-Path (Split-Path -Parent $nodeExecutable) 'node_modules\npm\bin\npm-cli.js'
$options = @{ Workspace = $workspace; ActiveBinary = $activeBinary; ActiveVersion = [version]'0.160.1'; GlobalPrefix = $globalPrefix; NodeExecutable = $nodeExecutable; NpmEntry = $npmEntry }

New-Item -ItemType Directory -Path $activeDirectory, $oldDirectory, $unknownDirectory -Force | Out-Null
New-FixtureCodexPackage -Directory $globalPackage -Version '0.159.3'
[IO.File]::WriteAllText($activeBinary, 'active')
[IO.File]::WriteAllText((Join-Path $oldDirectory 'codex.exe'), 'old')
foreach ($shim in @('codex', 'codex.cmd', 'codex.ps1')) {
    [IO.File]::WriteAllText((Join-Path $globalPrefix $shim), 'fixture')
}
$unrelatedPackage = Join-Path $globalPrefix 'node_modules\other-tool'
New-Item -ItemType Directory -Path $unrelatedPackage -Force | Out-Null
[IO.File]::WriteAllText((Join-Path $unrelatedPackage 'package.json'), '{"name":"other-tool","version":"1.0.0"}')

try {
    Assert-CleanupCheck (-not (Test-CodexPathWithin -Path ($managedRoot + '-other\file') -Directory $managedRoot)) '同名前缀目录不能通过边界检查。'
    $boundaryRejected = $false
    try { Assert-CodexCleanupTarget -Target $unknownDirectory -Parent $fixtureRoot }
    catch { $boundaryRejected = $true }
    Assert-CleanupCheck $boundaryRejected '必须拒绝直接父目录不匹配的删除目标。'

    $oldProcess = [pscustomobject]@{ ExecutablePath = (Join-Path $oldDirectory 'codex.exe') }
    $globalProcess = [pscustomobject]@{ ExecutablePath = (Join-Path $globalPackage 'vendor\codex.exe') }
    $pending = Remove-ObsoleteCodexPackages @options -Processes @($oldProcess, $globalProcess)
    Assert-CleanupCheck ($pending -is [bool] -and $pending) '被占用时必须返回单个待清理标志。'
    Assert-CleanupCheck ((Test-Path -LiteralPath $oldDirectory) -and (Test-Path -LiteralPath $globalPackage)) '仍在运行的旧包必须完整保留。'

    $pending = Remove-ObsoleteCodexPackages @options -Processes @([pscustomobject]@{ ExecutablePath = $null })
    Assert-CleanupCheck $pending '无法检查进程路径时必须延后清理。'
    Assert-CleanupCheck (Test-Path -LiteralPath $oldDirectory) '未知进程不能触发旧目录删除。'

    $pending = Remove-ObsoleteCodexPackages @options -Processes @([pscustomobject]@{ ExecutablePath = $activeBinary })
    Assert-CleanupCheck ($pending -is [bool] -and -not $pending) '清理完成必须返回单个 false，不能混入 npm 输出。'
    Assert-CleanupCheck (-not (Test-Path -LiteralPath $oldDirectory)) '旧 CLI 退出后必须删除旧项目目录。'
    Assert-CleanupCheck (-not (Test-Path -LiteralPath $globalPackage)) '必须通过真实 npm 卸载旧全局包。'
    foreach ($shim in @('codex', 'codex.cmd', 'codex.ps1')) {
        Assert-CleanupCheck (-not (Test-Path -LiteralPath (Join-Path $globalPrefix $shim))) 'npm 必须一并移除旧命令入口。'
    }
    Assert-CleanupCheck ((Test-Path -LiteralPath $activeBinary) -and (Test-Path -LiteralPath $unknownDirectory) -and (Test-Path -LiteralPath $unrelatedPackage)) '必须保留当前 CLI、未知目录和其他全局包。'

    New-FixtureCodexPackage -Directory $globalPackage -Version '0.161.0'
    $pending = Remove-ObsoleteCodexPackages @options -Processes @()
    Assert-CleanupCheck ((Test-Path -LiteralPath $globalPackage) -and -not $pending) '不能卸载版本更高的全局 CLI。'

    New-FixtureCodexPackage -Directory $globalPackage -Version '0.159.3'
    $options.ActiveBinary = Join-Path $globalPackage 'vendor\codex.exe'
    $pending = Remove-ObsoleteCodexPackages @options -Processes @()
    Assert-CleanupCheck (Test-Path -LiteralPath $globalPackage) '不能卸载当前配置仍在使用的全局 CLI。'

    $options.ActiveBinary = Join-Path $globalPrefix 'node_modules\@openai\codex-win32-x64\vendor\codex.exe'
    $pending = Remove-ObsoleteCodexPackages @options -Processes @()
    Assert-CleanupCheck (Test-Path -LiteralPath $globalPackage) '当前程序位于可选平台包时也必须保护全局安装。'

    $options.ActiveBinary = $activeBinary
    New-Item -ItemType Directory -Path $activeDirectory -Force | Out-Null
    [IO.File]::WriteAllText($activeBinary, 'active')
    $failingNpm = Join-Path $fixtureRoot 'failing-npm.js'
    [IO.File]::WriteAllText($failingNpm, 'process.exit(2)')
    $options.NpmEntry = $failingNpm
    $pending = Remove-ObsoleteCodexPackages @options -Processes @()
    Assert-CleanupCheck ($pending -and (Test-Path -LiteralPath $globalPackage) -and (Test-Path -LiteralPath $activeBinary)) 'npm 卸载失败应返回待重试标志，保留当前版本。'

    # 模拟目录联接；校验应在进入联接和递归删除前拒绝目标。
    New-Item -ItemType Directory -Path $oldDirectory -Force | Out-Null
    $junctionPath = Join-Path $oldDirectory 'linked'
    New-Item -ItemType Junction -Path $junctionPath -Target $unrelatedPackage | Out-Null
    $linkRejected = $false
    try { Assert-CodexCleanupTarget -Target $oldDirectory -Parent $managedRoot }
    catch { $linkRejected = $true }
    Assert-CleanupCheck $linkRejected '必须拒绝包含目录联接的清理目标。'
    Assert-CleanupCheck (Test-Path -LiteralPath (Join-Path $unrelatedPackage 'package.json')) '目录联接目标必须保持完整。'
    [IO.Directory]::Delete($junctionPath)
}
finally {
    if ($junctionPath -and (Test-Path -LiteralPath $junctionPath)) { [IO.Directory]::Delete($junctionPath) }
    $temporaryRoot = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\') + '\'
    if (-not $fixtureRoot.StartsWith($temporaryRoot, [StringComparison]::OrdinalIgnoreCase) -or
        (Split-Path -Leaf $fixtureRoot) -notlike 'codex-cli-cleanup-test-*') { throw '测试清理目录校验失败。' }
    Remove-Item -LiteralPath $fixtureRoot -Recurse -Force
}

Write-Output 'Codex CLI 旧包清理、进程占用、npm 卸载、当前版本保护和目录边界测试通过。'
