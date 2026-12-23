param(
    [string]$NodePath,
    [switch]$WaitForExit
)

$ErrorActionPreference = 'Stop'

# 判断完整路径是否位于指定目录内；Path 为待检查路径，Directory 为边界目录。
function Test-CodexPathWithin {
    param([string]$Path, [string]$Directory)

    if (-not $Path) { return $false }

    $boundary = [IO.Path]::GetFullPath($Directory).TrimEnd('\') + '\'
    return [IO.Path]::GetFullPath($Path).StartsWith($boundary, [StringComparison]::OrdinalIgnoreCase)
}

# 删除前验证绝对路径边界及链接，防止递归删除越界；Target 为目标，Parent 为允许的直接父目录。
function Assert-CodexCleanupTarget {
    param([string]$Target, [string]$Parent)

    $absoluteTarget = [IO.Path]::GetFullPath($Target).TrimEnd('\')
    $absoluteParent = [IO.Path]::GetFullPath($Parent).TrimEnd('\')

    if (-not [string]::Equals((Split-Path -Parent $absoluteTarget), $absoluteParent, [StringComparison]::OrdinalIgnoreCase)) {
        throw ('清理目录超出允许范围：' + $absoluteTarget)
    }

    $ancestor = $absoluteTarget
    while ($ancestor) {
        $item = Get-Item -LiteralPath $ancestor -Force
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw ('清理路径包含目录链接，已跳过：' + $ancestor)
        }
        $ancestor = Split-Path -Parent $ancestor
    }

    # 逐层检查后才进入子目录，不能先递归遍历未知链接。
    $directories = New-Object 'Collections.Generic.Stack[string]'
    $directories.Push($absoluteTarget)
    while ($directories.Count -gt 0) {
        foreach ($item in Get-ChildItem -LiteralPath $directories.Pop() -Force) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw ('清理目录包含链接，已跳过：' + $item.FullName)
            }
            if ($item.PSIsContainer) { $directories.Push($item.FullName) }
        }
    }
}

# 检查程序是否被占用；Directory 为旧包目录，Processes 为当前 Codex 进程快照。
function Test-CodexCleanupBusy {
    param([string]$Directory, [object[]]$Processes)

    foreach ($process in $Processes) {
        # 无权查看的进程也视为占用，不能猜测其安装位置。
        if (-not $process.ExecutablePath -or (Test-CodexPathWithin -Path $process.ExecutablePath -Directory $Directory)) {
            return $true
        }
    }
    return $false
}

# 清理已停用的本项目版本和更旧的全局 npm 包；各路径均由当前配置和 npm 前缀推导。
function Remove-ObsoleteCodexPackages {
    param([string]$Workspace, [string]$ActiveBinary, [version]$ActiveVersion, [string]$GlobalPrefix,
        [string]$NodeExecutable, [string]$NpmEntry, [object[]]$Processes)

    $pending = $false
    $managedRoot = Join-Path $Workspace 'apps\pc-agent\dist\codex-cli'

    if (Test-Path -LiteralPath $managedRoot -PathType Container) {
        foreach ($directory in Get-ChildItem -LiteralPath $managedRoot -Directory) {
            if ($directory.Name -notmatch '^\d+\.\d+\.\d+-[a-f0-9]{32}$' -or
                (Test-CodexPathWithin -Path $ActiveBinary -Directory $directory.FullName)) { continue }

            try {
                Assert-CodexCleanupTarget -Target $directory.FullName -Parent $managedRoot
                if (Test-CodexCleanupBusy -Directory $directory.FullName -Processes $Processes) {
                    $pending = $true
                    continue
                }
                Remove-Item -LiteralPath $directory.FullName -Recurse -Force
                Write-Host ('已清理旧 CLI 目录：' + $directory.FullName) -ForegroundColor Green
            }
            catch {
                $pending = $true
                Write-Warning ('旧 CLI 清理稍后重试：' + $_.Exception.Message)
            }
        }
    }

    $scopeDirectory = Join-Path $GlobalPrefix 'node_modules\@openai'
    $globalPackage = Join-Path $scopeDirectory 'codex'
    $manifestPath = Join-Path $globalPackage 'package.json'

    if ((Test-Path -LiteralPath $manifestPath -PathType Leaf) -and
        -not (Test-CodexPathWithin -Path $ActiveBinary -Directory $scopeDirectory)) {
        try {
            Assert-CodexCleanupTarget -Target $globalPackage -Parent $scopeDirectory
            $manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($manifest.name -ne '@openai/codex' -or $manifest.version -notmatch '^\d+\.\d+\.\d+$') {
                throw '全局包身份或版本无法确认，未卸载。'
            }

            if ([version]$manifest.version -lt $ActiveVersion) {
                if (Test-CodexCleanupBusy -Directory $scopeDirectory -Processes $Processes) {
                    $pending = $true
                } else {
                    # npm 同时清理包、可选平台依赖和 codex/codex.cmd/codex.ps1 入口。
                    & $NodeExecutable $NpmEntry uninstall --global --prefix $GlobalPrefix '@openai/codex' --ignore-scripts --no-audit --no-fund | Out-Host
                    if ($LASTEXITCODE -ne 0 -or (Test-Path -LiteralPath $manifestPath)) {
                        throw 'npm 卸载旧全局包失败。'
                    }
                    Write-Host ('已卸载旧全局 CLI：' + $globalPackage) -ForegroundColor Green
                }
            }
        }
        catch {
            $pending = $true
            Write-Warning ('旧全局 CLI 清理稍后重试：' + $_.Exception.Message)
        }
    }

    return $pending
}

# 不带 NodePath 时仅加载函数，供隔离测试使用。
if (-not $NodePath) { return }

$workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$npmEntry = Join-Path (Split-Path -Parent $NodePath) 'node_modules\npm\bin\npm-cli.js'
$cleanupMutex = New-Object Threading.Mutex($false, 'Local\CodeRCLIUpdate')
$deadline = [DateTime]::UtcNow.AddHours(24)
$pending = $true

try {
    do {
        $lockHeld = $false
        try {
            try { $lockHeld = $cleanupMutex.WaitOne(0) }
            catch [Threading.AbandonedMutexException] { $lockHeld = $true }

            if ($lockHeld) {
                # 每次重读配置，避免后台清理误删下一次更新选中的版本。
                Remove-Item Env:CODEX_BIN -ErrorAction SilentlyContinue
                $configurationText = & $NodePath --import ([Uri](Join-Path $workspace 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri (Join-Path $PSScriptRoot 'account-shortcut-config.mjs') $workspace
                if ($LASTEXITCODE -ne 0) { throw '无法读取当前 CLI 配置。' }
                $configuration = $configurationText | ConvertFrom-Json
                $versionText = & $configuration.codex --version
                if ($LASTEXITCODE -ne 0 -or "$versionText" -notmatch '^codex-cli (\d+\.\d+\.\d+)$') {
                    throw '当前 CLI 校验失败，未清理旧包。'
                }
                $activeVersion = [version]$Matches[1]
                $globalPrefix = & $NodePath $npmEntry prefix --global
                if ($LASTEXITCODE -ne 0 -or -not [IO.Path]::IsPathRooted("$globalPrefix".Trim())) {
                    throw '无法确认全局 npm 安装目录。'
                }
                $processes = @(Get-CimInstance Win32_Process -Filter "Name = 'codex.exe'")
                $pending = Remove-ObsoleteCodexPackages -Workspace $workspace -ActiveBinary $configuration.codex -ActiveVersion $activeVersion -GlobalPrefix "$globalPrefix".Trim() -NodeExecutable $NodePath -NpmEntry $npmEntry -Processes $processes
            }
        }
        catch {
            $pending = $true
            Write-Warning ('CLI 清理稍后重试：' + $_.Exception.Message)
        }
        finally {
            if ($lockHeld) { $cleanupMutex.ReleaseMutex() }
        }

        if (-not $WaitForExit -or -not $pending) { break }
        Start-Sleep -Seconds 15
    } while ([DateTime]::UtcNow -lt $deadline)
}
finally { $cleanupMutex.Dispose() }

if ($pending -and -not $WaitForExit) {
    $logDirectory = Join-Path $configuration.privateDirectory 'logs'
    New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
    $logId = 'cli-cleanup-' + [Guid]::NewGuid().ToString('N')
    $arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -NodePath "{1}" -WaitForExit' -f $PSCommandPath, $NodePath
    Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList $arguments -WorkingDirectory $workspace -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDirectory ($logId + '.out.log')) -RedirectStandardError (Join-Path $logDirectory ($logId + '.err.log')) | Out-Null
    Write-Host '旧 CLI 尚未释放或清理失败，已安排后台重试；关闭旧 CLI 窗口后自动清理。' -ForegroundColor Yellow
} elseif ($pending) {
    Write-Warning '旧包清理重试已超时，下次运行更新快捷方式时会继续清理。'
}
