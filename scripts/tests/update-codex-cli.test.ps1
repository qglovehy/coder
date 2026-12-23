$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot '..\update-codex-cli.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$parseErrors)

if ($parseErrors.Count -gt 0) {
    throw ($parseErrors | Out-String)
}

# 只加载配置处理函数，不下载、不切换真实配置、不重启代理。
foreach ($functionName in @('Set-CodexBinarySetting', 'Write-AgentEnvironment')) {
    $functionAst = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $functionName }, $true)
    . ([scriptblock]::Create($functionAst.Extent.Text))
}

# 检查配置和原子保存结果；Condition 是断言条件，Message 是失败原因。
function Assert-UpdateCheck {
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) {
        throw $Message
    }
}

$binary = 'D:\项目目录\Codex CLI\codex.exe'
$expectedSetting = 'CODEX_BIN="D:/项目目录/Codex CLI/codex.exe"'
$source = "# CODEX_BIN=comment`r`nAGENT_TOKEN=keep-me`r`nCODEX_BIN=old # note`r`nexport CODEX_BIN=duplicate`r`nAGENT_PORT=8787`r`n"
$updated = Set-CodexBinarySetting -Content $source -Binary $binary

Assert-UpdateCheck ($updated.Contains("# CODEX_BIN=comment`r`nAGENT_TOKEN=keep-me`r`n")) '必须保留注释、其他配置和 CRLF。'
Assert-UpdateCheck ($updated.Contains("$expectedSetting`r`n$expectedSetting`r`nAGENT_PORT=8787`r`n")) '必须更新所有生效的重复配置，支持中文和空格路径。'
Assert-UpdateCheck ((Set-CodexBinarySetting -Content 'AGENT_PORT=8787' -Binary $binary) -ceq ("AGENT_PORT=8787`n" + $expectedSetting + "`n")) '追加配置前必须补齐换行。'
Assert-UpdateCheck ((Set-CodexBinarySetting -Content '' -Binary $binary) -ceq ($expectedSetting + "`n")) '必须支持首次创建配置。'
Assert-UpdateCheck ((Set-CodexBinarySetting -Content "AGENT_PORT=8787`n" -Binary $binary) -ceq ("AGENT_PORT=8787`n" + $expectedSetting + "`n")) '必须保留 LF 换行，不插入多余空行。'

$fixtureRoot = [IO.Path]::GetFullPath((Join-Path $env:TEMP ('codex-cli-update-test-' + [Guid]::NewGuid().ToString('N'))))
$environmentPath = Join-Path $fixtureRoot '.env'
$encoding = New-Object Text.UTF8Encoding($false)

New-Item -ItemType Directory -Path $fixtureRoot | Out-Null

try {
    Write-AgentEnvironment -Content $source -TemporaryPath (Join-Path $fixtureRoot 'first.tmp')
    Assert-UpdateCheck ([IO.File]::ReadAllText($environmentPath, $encoding) -ceq $source) '首次原子创建必须写入完整内容。'

    Write-AgentEnvironment -Content $updated -TemporaryPath (Join-Path $fixtureRoot 'next.tmp')
    Assert-UpdateCheck ([IO.File]::ReadAllText($environmentPath, $encoding) -ceq $updated) '替换必须保存完整 UTF-8 配置。'

    Write-AgentEnvironment -Content $source -TemporaryPath (Join-Path $fixtureRoot 'rollback.tmp')
    Assert-UpdateCheck ([IO.File]::ReadAllText($environmentPath, $encoding) -ceq $source) '回滚必须恢复原配置。'
    Assert-UpdateCheck (@(Get-ChildItem -LiteralPath $fixtureRoot -Filter '*.tmp').Count -eq 0) '原子保存不得遗留含配置的临时文件。'
}
finally {
    $temporaryRoot = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\') + '\'

    if (-not $fixtureRoot.StartsWith($temporaryRoot, [StringComparison]::OrdinalIgnoreCase) -or
        (Split-Path -Leaf $fixtureRoot) -notlike 'codex-cli-update-test-*') {
        throw '测试清理目录校验失败。'
    }

    Remove-Item -LiteralPath $fixtureRoot -Recurse -Force
}

Write-Output 'Codex CLI 更新配置、重复键、中文路径、原子保存和回滚测试通过。'
