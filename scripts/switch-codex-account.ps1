param(
    [Parameter(Mandatory = $true)]
    [string]$NodePath
)

$ErrorActionPreference = 'Stop'
$encoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = $encoding
$OutputEncoding = $encoding
$Host.UI.RawUI.WindowTitle = 'CodeR - 切换账号'
$agentWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$loginMutex = New-Object Threading.Mutex($false, 'Local\CodeRAccountSwitch')
$lockHeld = $false

try {
    try {
        $lockHeld = $loginMutex.WaitOne(0)
    }
    catch [Threading.AbandonedMutexException] {
        $lockHeld = $true
    }

    if (-not $lockHeld) {
        throw '已有账号切换窗口，请在原窗口完成登录。'
    }

    if (-not (Test-Path -LiteralPath $NodePath -PathType Leaf)) {
        throw '找不到 Node.js，请更新快捷方式中的 NodePath。'
    }
    $configurationText = & $NodePath --import ([Uri](Join-Path $agentWorkspace 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri (Join-Path $PSScriptRoot 'account-shortcut-config.mjs') $agentWorkspace

    if ($LASTEXITCODE -ne 0) {
        throw '无法读取电脑代理的登录配置。'
    }
    $configuration = $configurationText | ConvertFrom-Json

    if (-not (Test-Path -LiteralPath $configuration.codex -PathType Leaf)) {
        throw '找不到电脑代理使用的 Codex CLI。'
    }
    $env:CODEX_HOME = $configuration.codexHome
    $env:CODER_CODEX_HOME = $configuration.codexHome
    $env:CODEX_BIN = $configuration.codex

    Write-Host ('CLI 独立授权和历史目录：' + $configuration.codexHome) -ForegroundColor Cyan

    Write-Host '1/3 退出 Codex CLI 当前账号...' -ForegroundColor Cyan

    & $configuration.codex --config 'cli_auth_credentials_store="file"' logout

    if ($LASTEXITCODE -ne 0) {
        throw '退出登录失败，已停止后续步骤。'
    }

    Write-Host "`n2/3 打开浏览器登录。请在网页中确认或切换到目标账号。" -ForegroundColor Cyan

    Write-Host '完成网页授权后，请等待本窗口显示登录成功。'

    & $configuration.codex --config 'cli_auth_credentials_store="file"' login

    if ($LASTEXITCODE -ne 0) {
        throw '登录失败或被取消，代理未重启。'
    }

    & $configuration.codex --config 'cli_auth_credentials_store="file"' login status

    if ($LASTEXITCODE -ne 0) {
        throw '登录状态确认失败，代理未重启。'
    }

    Write-Host "`n登录成功。3/3 正在重启 pc-agent..." -ForegroundColor Green

    & (Join-Path $PSScriptRoot 'start-agent.ps1') -NodePath $NodePath -Restart

    Write-Host "`n完成：账号已登录，电脑代理已重启。手机稍后会自动重连。" -ForegroundColor Green
}
catch {
    Write-Host ("`n操作未完成：" + $_.Exception.Message) -ForegroundColor Red
}
finally {
    if ($lockHeld) {
        $loginMutex.ReleaseMutex()
    }

    $loginMutex.Dispose()
}

Read-Host '按 Enter 关闭窗口' | Out-Null
