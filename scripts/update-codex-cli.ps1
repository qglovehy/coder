param(
    [Parameter(Mandatory = $true)]
    [string]$NodePath
)

$ErrorActionPreference = 'Stop'
$encoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = $encoding
$OutputEncoding = $encoding
$Host.UI.RawUI.WindowTitle = 'CodeR - 更新 Codex CLI'
$agentWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$environmentPath = $null
$npmEntry = Join-Path (Split-Path -Parent $NodePath) 'node_modules\npm\bin\npm-cli.js'
$registry = 'https://registry.npmjs.org'
$updateMutex = New-Object Threading.Mutex($false, 'Local\CodeRCLIUpdate')
$lockHeld = $false
$configurationChanged = $false
$previousEnvironment = $null
$nextEnvironment = $null
$previousBinaryOverride = $env:CODEX_BIN
$cleanupReady = $false
$exitCode = 0

# 保留其他配置和换行，只更新 CLI 路径；Content 为原配置，Binary 为新版程序路径。
function Set-CodexBinarySetting {
    param([string]$Content, [string]$Binary)

    $setting = 'CODEX_BIN="' + $Binary.Replace('\', '/') + '"'
    $pattern = '(?m)^[ \t]*(?:export[ \t]+)?CODEX_BIN[ \t]*=[^\r\n]*'

    if ([regex]::IsMatch($Content, $pattern)) {
        return [regex]::Replace($Content, $pattern, [Text.RegularExpressions.MatchEvaluator]{ param($match) $setting })
    }

    $newline = "`n"

    if ($Content.Contains("`r`n")) {
        $newline = "`r`n"
    }

    if ($Content.Length -gt 0 -and -not $Content.EndsWith("`n")) {
        $Content += $newline
    }

    return $Content + $setting + $newline
}

# 原子保存配置；Content 为目标内容，TemporaryPath 为同磁盘上的临时文件。
function Write-AgentEnvironment {
    param([string]$Content, [string]$TemporaryPath)

    [IO.File]::WriteAllText($TemporaryPath, $Content, $encoding)

    if ([IO.File]::Exists($environmentPath)) {
        $backupPath = $TemporaryPath + '.previous'
        [IO.File]::Replace($TemporaryPath, $environmentPath, $backupPath)
        Remove-Item -LiteralPath $backupPath
    } else {
        [IO.File]::Move($TemporaryPath, $environmentPath)
    }
}

try {
    try {
        $lockHeld = $updateMutex.WaitOne(0)
    }
    catch [Threading.AbandonedMutexException] {
        $lockHeld = $true
    }

    if (-not $lockHeld) {
        throw '已有更新窗口，请等待该窗口完成。'
    }

    foreach ($requiredFile in @($NodePath, $npmEntry, (Join-Path $agentWorkspace 'node_modules\tsx\dist\loader.mjs'))) {
        if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
            throw ('找不到更新所需文件：' + $requiredFile)
        }
    }

    $configurationText = & $NodePath --import ([Uri](Join-Path $agentWorkspace 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri (Join-Path $PSScriptRoot 'account-shortcut-config.mjs') $agentWorkspace

    if ($LASTEXITCODE -ne 0) {
        throw '无法读取电脑代理的配置位置。'
    }

    $configuration = $configurationText | ConvertFrom-Json
    $environmentPath = $configuration.environmentPath
    $environmentExisted = [IO.File]::Exists($environmentPath)
    $previousEnvironment = ''

    if ($environmentExisted) {
        $previousEnvironment = [IO.File]::ReadAllText($environmentPath, $encoding)
    }

    Write-Host '1/4 检查官方 npm 稳定版...' -ForegroundColor Cyan
    $latestVersion = & $NodePath $npmEntry view '@openai/codex@latest' version --registry=$registry --fetch-retries=2 --fetch-timeout=60000

    if ($LASTEXITCODE -ne 0 -or "$latestVersion" -notmatch '^\d+\.\d+\.\d+$') {
        throw '无法获取官方稳定版版本号，未更改当前 CLI。'
    }

    $latestVersion = "$latestVersion".Trim()
    $configurationText = & $NodePath --import ([Uri](Join-Path $agentWorkspace 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri (Join-Path $PSScriptRoot 'account-shortcut-config.mjs') $agentWorkspace

    if ($LASTEXITCODE -ne 0) {
        throw '无法读取当前 CLI 配置。'
    }

    $configuration = $configurationText | ConvertFrom-Json
    $currentVersion = & $configuration.codex --version

    if ($LASTEXITCODE -ne 0) {
        throw '当前 CLI 版本检查失败。'
    }

    Write-Host ('当前：' + $currentVersion + '；最新稳定版：' + $latestVersion)

    if ("$currentVersion" -match '^codex-cli (\d+\.\d+\.\d+)$' -and [version]$Matches[1] -ge [version]$latestVersion) {
        Write-Host '当前版本已达到或高于最新稳定版，无需更新。' -ForegroundColor Green
        $cleanupReady = $true
    } else {
        Write-Host '2/4 下载到新目录，现有 CLI 可继续运行...' -ForegroundColor Cyan
        $installationDirectory = Join-Path $agentWorkspace ('apps\pc-agent\dist\codex-cli\' + $latestVersion + '-' + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $installationDirectory -Force | Out-Null
        & $NodePath $npmEntry install --prefix $installationDirectory ('@openai/codex@' + $latestVersion) --registry=$registry --ignore-scripts --include=optional --no-audit --no-fund --fetch-retries=2 --fetch-timeout=60000

        if ($LASTEXITCODE -ne 0) {
            throw '下载或安装失败，当前 CLI 和代理配置未更改。'
        }

        $candidates = @(Get-ChildItem -LiteralPath (Join-Path $installationDirectory 'node_modules\@openai') -Filter codex.exe -File -Recurse)

        if ($candidates.Count -ne 1) {
            throw '安装包中未找到唯一的 Windows Codex 程序，未切换版本。'
        }

        $newBinary = $candidates[0].FullName
        $verifiedVersion = & $newBinary --version

        if ($LASTEXITCODE -ne 0 -or "$verifiedVersion".Trim() -ne ('codex-cli ' + $latestVersion)) {
            throw '新版 CLI 运行或版本校验失败，未切换版本。'
        }

        Write-Host '3/4 校验通过，切换电脑代理和独立 CLI 的程序路径...' -ForegroundColor Cyan

        if ([IO.File]::Exists($environmentPath) -ne $environmentExisted -or
            ($environmentExisted -and [IO.File]::ReadAllText($environmentPath, $encoding) -cne $previousEnvironment)) {
            throw '下载期间代理配置被其他程序修改，请重新更新。'
        }

        $portableBinary = './' + $newBinary.Substring($agentWorkspace.TrimEnd('\').Length + 1).Replace('\', '/')
        $nextEnvironment = Set-CodexBinarySetting -Content $previousEnvironment -Binary $portableBinary
        Write-AgentEnvironment -Content $nextEnvironment -TemporaryPath ($environmentPath + '.next')
        $configurationChanged = $true
        Remove-Item Env:CODEX_BIN -ErrorAction SilentlyContinue

        Write-Host '4/4 重启电脑代理，正在执行的手机任务会中断...' -ForegroundColor Cyan
        $powershellPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        & $powershellPath -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'start-agent.ps1') -NodePath $NodePath -Restart

        if ($LASTEXITCODE -ne 0) {
            throw '新版代理启动失败。'
        }

        $configurationChanged = $false
        $cleanupReady = $true
        Write-Host ('更新完成：' + $verifiedVersion) -ForegroundColor Green
        Write-Host '手机稍后会自动重连；已打开的独立 CLI 窗口请关闭后重新打开。'
    }
}
catch {
    $exitCode = 1
    Write-Host ('更新未完成：' + $_.Exception.Message) -ForegroundColor Red

    if ($configurationChanged) {
        try {
            if ([IO.File]::ReadAllText($environmentPath, $encoding) -cne $nextEnvironment) {
                throw '配置已被其他程序修改，未覆盖；请手动检查 CODEX_BIN 并重启代理。'
            }

            if ($environmentExisted) {
                Write-AgentEnvironment -Content $previousEnvironment -TemporaryPath ($environmentPath + '.rollback')
            } else {
                Remove-Item -LiteralPath $environmentPath
            }

            $env:CODEX_BIN = $previousBinaryOverride
            Write-Host '已恢复原 CLI 配置，正在尝试恢复电脑代理。' -ForegroundColor Yellow
            & $powershellPath -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'start-agent.ps1') -NodePath $NodePath -Restart

            if ($LASTEXITCODE -ne 0) {
                throw '原配置已恢复，但代理恢复失败，请使用“重启 PC Agent”快捷方式。'
            }
        }
        catch {
            Write-Host ('恢复提示：' + $_.Exception.Message) -ForegroundColor Red
        }
    }
}
finally {
    $env:CODEX_BIN = $previousBinaryOverride

    if ($lockHeld) {
        $updateMutex.ReleaseMutex()
    }

    $updateMutex.Dispose()
}

if ($cleanupReady) {
    try {
        Write-Host '清理已停用的旧 Codex CLI 包...' -ForegroundColor Cyan
        & (Join-Path $PSScriptRoot 'cleanup-codex-cli.ps1') -NodePath $NodePath
    }
    catch {
        Write-Warning ('新版 CLI 已就绪，但旧包清理未完成，下次更新时重试：' + $_.Exception.Message)
    }
    finally { $env:CODEX_BIN = $previousBinaryOverride }
}

Read-Host '按 Enter 关闭窗口' | Out-Null

exit $exitCode
