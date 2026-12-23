$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\mobile-cloud-artifact.ps1')

# 验证解析、筛选和保存结果；Condition 是断言条件，Message 是失败提示。
function Assert-PackCheck {
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) {
        throw $Message
    }
}

$testPowerShell = Join-Path $PSHOME 'powershell.exe'
$cliResponse = @(Invoke-MobileCloudCli -CliPath $testPowerShell -Arguments '-NoProfile -Command "Write-Output ready"')

Assert-PackCheck ($cliResponse -contains 'ready') '真实子进程输出必须正确读取。'

$compileError = ''

try {
    Invoke-MobileCloudCli -CliPath $testPowerShell -Arguments '-NoProfile -Command "Write-Output ''Build failed with errors.''; exit 0"' -ShowOutput | Out-Null
} catch {
    $compileError = $_.Exception.Message
}

Assert-PackCheck ($compileError.Contains('Build failed with errors.')) '云打包应保留编译失败原因，即使 CLI 返回成功码。'

foreach ($commandCase in @(
    @{ Arguments = '-NoProfile -Command "exit 7"'; Timeout = 10; Expected = '退出码 7' },
    @{ Arguments = '-NoProfile -Command "[Console]::Error.WriteLine(''This StreamMessageReader is already running.''); exit 0"'; Timeout = 10; Expected = 'This StreamMessageReader is already running.' },
    @{ Arguments = '-NoProfile -Command "Start-Sleep -Seconds 10"'; Timeout = 1; Expected = 'CLI 响应超时' }
)) {
    $cliFailure = ''

    try {
        Invoke-MobileCloudCli -CliPath $testPowerShell -Arguments $commandCase.Arguments -TimeoutSeconds $commandCase.Timeout | Out-Null
    } catch {
        $cliFailure = $_.Exception.Message
    }

    Assert-PackCheck ($cliFailure.Contains($commandCase.Expected)) '真实子进程异常退出和无响应必须有界失败。'
}

$startedAt = [datetime]'2026-10-03 11:36:00'
$oldSuccess = '时间: 2026-10-03 10:52:21 类型: Android云端证书 打包成功 安装包下载地址: https://example.com/old'
$newPending = '时间: 2026-10-03 11:37:28 类型: Android云端证书 正在云端打包'
$newSuccess = '时间: 2026-10-03 11:37:28 类型: Android云端证书 打包成功 安装包下载地址: https://example.com/new （临时地址）'
$iosSuccess = '时间: 2026-10-03 11:36:05 类型: iOS Appstore 打包成功 下载地址: https://example.com/ios'

Assert-MobileCloudPackSubmission -Lines @('编译成功。', '已提交云端打包，正在排队。') -ExitCode 0

foreach ($submission in @(
    @{ Lines = @('云端服务器返回错误: <br>你今天已打包很多次了，让云打包服务器休息休息吧。'); ExitCode = 0; Expected = '你今天已打包很多次了' },
    @{ Lines = @('云端服务器返回错误: <br>打包文件无法解析，请重新提交'); ExitCode = 0; Expected = '打包文件无法解析' },
    @{ Lines = @('未检测到HBuilderX'); ExitCode = 0; Expected = '未检测到HBuilderX' },
    @{ Lines = @('client verify timeout'); ExitCode = 0; Expected = 'client verify timeout' },
    @{ Lines = @('未检测到已打开的HBuilderX，请先执行cli open启动HBuilderX后再重试'); ExitCode = 0; Expected = '未检测到已打开的HBuilderX' },
    @{ Lines = @('编译失败'); ExitCode = 1; Expected = 'App 编译失败' },
    @{ Lines = @(); ExitCode = 1; Expected = '云打包未成功' },
    @{ Lines = @('14:35:44.035 项目编译失败，请在HBuilder X控制台查看详细信息'); ExitCode = 0; Expected = '项目编译失败' },
    @{ Lines = @('14:35:44.013 x Build failed in 16.37s', '14:35:44.017 Invalid value "iife" for option "output.format" - UMD and IIFE output formats are not supported for code-splitting builds.', '14:35:44.023 Build failed with errors.'); ExitCode = 0; Expected = 'Invalid value "iife"' },
    @{ Lines = @('Build failed with errors.'); ExitCode = 0; Expected = 'Build failed with errors' },
    @{ Lines = @("-1:cli:命令'pack'不存在或缺少参数 当前命令执行错误"); ExitCode = 0; Expected = '不存在或缺少参数' },
    @{ Lines = @('[uniapp-extension] 参数 config 为文件路径，请填写一个有效的文件路径'); ExitCode = 0; Expected = '请填写一个有效的文件路径' },
    @{ Lines = @('配置文件 pack.json 文件不存在'); ExitCode = 0; Expected = '文件不存在' },
    @{ Lines = @('项目 mobile 不存在，请先导入'); ExitCode = 0; Expected = '不存在，请先导入' }
)) {
    $submissionError = ''

    try {
        Assert-MobileCloudPackSubmission -Lines $submission.Lines -ExitCode $submission.ExitCode
    } catch {
        $submissionError = $_.Exception.Message
    }

    Assert-PackCheck ($submissionError.Contains($submission.Expected)) '提交失败或云端拒绝必须报告真实原因，不能继续等待安装包。'
    Assert-PackCheck (-not $submissionError.Contains('<br>')) '云端 HTML 错误应转为可读文字。'
}

$originalStatusReader = ${function:Read-MobileCloudPackStatus}
$script:readinessProbes = 0
$script:readinessSleeps = 0

# 模拟插件注册前后的只读响应；CliPath、ProjectPath 与真实状态查询参数一致。
function Read-MobileCloudPackStatus {
    param([string]$CliPath, [string]$ProjectPath, [int]$TimeoutSeconds)

    $script:readinessProbes++

    if ($script:readinessProbes -eq 1) {
        throw 'HBuilderX CLI 响应超时；云端任务没有被取消。'
    }

    if ($script:readinessProbes -eq 2) {
        throw "HBuilderX CLI 执行失败：-1:cli:命令'pack status'不存在或缺少参数 当前命令执行错误"
    }

    return @('项目 mobile 的打包状态：')
}

# 记录重试等待，不让测试实际休眠；Seconds 为等待秒数。
function Start-Sleep {
    param([int]$Seconds)

    Assert-PackCheck ($Seconds -eq 2) '插件就绪检查应短暂等待后重试。'

    $script:readinessSleeps++
}

$originalCliInvoker = ${function:Invoke-MobileCloudCli}
$script:ideCalls = @()
$script:ideMode = 'cold'
$script:projectAttempts = 0

# 模拟 IDE 冷启动超时和随后恢复，Arguments 为待验证的 CLI 命令。
function Invoke-MobileCloudCli {
    param([string]$CliPath, [string]$Arguments, [int]$TimeoutSeconds = 30)

    $script:ideCalls += $Arguments

    if ($script:ideMode -eq 'warm') {
        return @('ok')
    }

    if ($script:ideMode -eq 'fatal') {
        throw 'HBuilderX CLI 执行失败：权限不足'
    }

    if ($Arguments -eq 'project list') {
        throw 'HBuilderX CLI 执行失败：未检测到已打开的HBuilderX'
    }

    if ($Arguments -eq 'open') {
        throw 'HBuilderX CLI 执行失败：client verify timeout'
    }

    $script:projectAttempts++

    if ($script:projectAttempts -eq 1 -or $script:ideMode -eq 'timeout') {
        throw 'HBuilderX CLI 响应超时；云端任务没有被取消。'
    }

    return @('ok')
}

try {
    Wait-MobileCloudIdeReady -CliPath 'fixture-cli' -ProjectPath 'fixture project'

    Assert-PackCheck ($script:projectAttempts -eq 2) 'open 超时后必须继续等待项目导入恢复。'
    Assert-PackCheck (@($script:ideCalls | Where-Object { $_ -eq 'open' }).Count -eq 1) '冷启动只能启动一次 IDE。'
    Assert-PackCheck (@($script:ideCalls | Where-Object { $_ -match '^pack' }).Count -eq 0) '启动等待不能提交云打包。'

    $script:ideMode = 'warm'
    $script:ideCalls = @()

    Wait-MobileCloudIdeReady -CliPath 'fixture-cli' -ProjectPath 'fixture project'

    Assert-PackCheck (($script:ideCalls -join '|') -eq 'project list|project open --path "fixture project"') '现有 IDE 应直接复用并正确引用项目路径。'

    foreach ($mode in @('timeout', 'fatal')) {
        $script:ideMode = $mode
        $failure = ''

        try {
            Wait-MobileCloudIdeReady -CliPath 'fixture-cli' -ProjectPath 'fixture project' -TimeoutSeconds 0
        } catch {
            $failure = $_.Exception.Message
        }

        if ($mode -eq 'timeout') {
            Assert-PackCheck ($failure.Contains('项目导入超时，未提交云打包')) '启动一直未完成时必须有界退出。'
        } else {
            Assert-PackCheck ($failure.Contains('权限不足')) '非初始化错误必须立即报告原始原因。'
        }
    }

    $script:readinessSleeps = 0

    Wait-MobileCloudPackReady -CliPath 'fixture-cli' -ProjectPath 'fixture-project'

    Assert-PackCheck ($script:readinessProbes -eq 3 -and $script:readinessSleeps -eq 2) '冷启动应先等插件注册成功，不能提前提交打包。'

    $script:readinessProbes = 0
    $timeoutRejected = $false

    try {
        Wait-MobileCloudPackReady -CliPath 'fixture-cli' -ProjectPath 'fixture-project' -TimeoutSeconds 0
    } catch {
        $timeoutRejected = $_.Exception.Message.Contains('初始化超时，未提交云打包')
    }

    Assert-PackCheck $timeoutRejected '插件一直未就绪时必须明确失败，不继续等待 APK。'

    # 插件权限错误不能按初始化未完成处理；参数与真实查询一致。
    function Read-MobileCloudPackStatus {
        param([string]$CliPath, [string]$ProjectPath, [int]$TimeoutSeconds)

        throw '插件配置错误：权限不足'
    }

    $fatalPluginError = ''

    try {
        Wait-MobileCloudPackReady -CliPath 'fixture-cli' -ProjectPath 'fixture-project'
    } catch {
        $fatalPluginError = $_.Exception.Message
    }

    Assert-PackCheck ($fatalPluginError -eq '插件配置错误：权限不足') '插件永久错误应立即报告，不应重试掩盖。'
} finally {
    Set-Item -Path Function:\Invoke-MobileCloudCli -Value $originalCliInvoker

    Set-Item -Path Function:\Read-MobileCloudPackStatus -Value $originalStatusReader

    Remove-Item -Path Function:\Start-Sleep
}

Assert-PackCheck (-not (Get-MobileCloudPackResult -Lines @($oldSuccess) -StartedAt $startedAt)) '不应返回历史成功包。'

$pending = Get-MobileCloudPackResult -Lines @($oldSuccess, $newPending, $iosSuccess) -StartedAt $startedAt

Assert-PackCheck ($pending.State -eq 'pending' -and -not $pending.Url) '本轮排队时不能取历史或 iOS 下载地址。'

$success = Get-MobileCloudPackResult -Lines @($oldSuccess, $newSuccess) -StartedAt $startedAt

Assert-PackCheck ($success.State -eq 'completed' -and $success.Url -eq 'https://example.com/new') '应取本轮完整下载地址，排除中文括号。'

$failed = Get-MobileCloudPackResult -Lines @('时间: 2026-10-03 11:37:28 类型: Android云端证书 打包失败') -StartedAt $startedAt

Assert-PackCheck ($failed.State -eq 'failed') '本轮失败应明确返回失败。'

$sameSecond = Get-MobileCloudPackResult -Lines @($newSuccess) -StartedAt ([datetime]'2026-10-03 11:37:28.500')

Assert-PackCheck ($sameSecond.State -eq 'completed') 'CLI 时间精度为秒，不能漏掉同秒提交的任务。'

Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression

$fixtureDirectory = Join-Path ([IO.Path]::GetTempPath()) ('coder-apk-test-' + [Guid]::NewGuid().ToString('N'))
$validDestination = Join-Path $fixtureDirectory 'valid.apk'
$badDestination = Join-Path $fixtureDirectory 'bad.apk'
$script:downloadMode = 'apk'
$script:downloadCount = 0

# 用文件响应替代网络，验证真正的 ZIP 检查与临时文件操作；各参数与下载命令一致。
function Invoke-WebRequest {
    param([Uri]$Uri, [string]$OutFile, [int]$TimeoutSec, [switch]$UseBasicParsing)

    $script:downloadCount += 1

    if ($script:downloadMode -eq 'apk') {
        $zip = [IO.Compression.ZipFile]::Open($OutFile, [IO.Compression.ZipArchiveMode]::Create)

        try {
            [void]$zip.CreateEntry('AndroidManifest.xml')
        } finally {
            $zip.Dispose()
        }
    } else {
        [IO.File]::WriteAllText($OutFile, '<html>download failed</html>')

        if ($script:downloadMode -eq 'networkError') {
            throw '模拟下载中断'
        }
    }
}

New-Item -ItemType Directory -Path $fixtureDirectory | Out-Null

try {
    $savedPath = Save-MobileCloudApk -Url 'https://example.com/new' -Destination $validDestination

    Assert-PackCheck ($savedPath -eq $validDestination -and (Test-Path -LiteralPath $validDestination)) '有效 APK 应保存到目标路径。'

    $script:downloadMode = 'html'
    $htmlRejected = $false

    try {
        Save-MobileCloudApk -Url 'https://example.com/new' -Destination $badDestination | Out-Null
    } catch {
        $htmlRejected = $true
    }

    Assert-PackCheck ($htmlRejected -and -not (Test-Path -LiteralPath $badDestination)) 'HTML 错误页不能保存成 APK。'

    $script:downloadMode = 'networkError'
    $networkRejected = $false

    try {
        Save-MobileCloudApk -Url 'https://example.com/new' -Destination $badDestination | Out-Null
    } catch {
        $networkRejected = $true
    }

    Assert-PackCheck ($networkRejected -and @(Get-ChildItem -LiteralPath $fixtureDirectory -Filter *.partial).Count -eq 0) '下载失败应清理临时文件。'

    $beforeOverwrite = $script:downloadCount
    $overwriteRejected = $false

    try {
        Save-MobileCloudApk -Url 'https://example.com/new' -Destination $validDestination | Out-Null
    } catch {
        $overwriteRejected = $true
    }

    Assert-PackCheck ($overwriteRejected -and $script:downloadCount -eq $beforeOverwrite) '已有安装包不得覆盖或重复下载。'

    Write-Output '云端拒绝识别、状态筛选、同秒任务、APK 校验、失败清理及防覆盖检查通过（未提交打包）。'
} finally {
    foreach ($fixtureFile in @($validDestination, $badDestination)) {
        if (Test-Path -LiteralPath $fixtureFile -PathType Leaf) {
            Remove-Item -LiteralPath $fixtureFile
        }
    }

    Remove-Item -LiteralPath $fixtureDirectory
}
