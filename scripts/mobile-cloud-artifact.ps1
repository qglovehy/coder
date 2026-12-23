# 云打包提交校验、状态查询与安装包下载。
# 识别 CLI 与 IDE 断开时的错误；Message 为 CLI 输出或错误消息。
function Test-MobileCloudConnectionError {
    param([string]$Message)

    return $Message -match '与主程序的连接已中断|This StreamMessageReader is already running|未检测到.*HBuilderX|client verify.*(?:timeout|timed?\s*out|超时)'
}

# 识别 CLI 返回成功码但输出参数或命令错误；Lines 为日志，ExitCode 为退出码。
function Assert-MobileCloudCliResult {
    param([string[]]$Lines, [int]$ExitCode)

    foreach ($line in $Lines) {
        if ((Test-MobileCloudConnectionError -Message $line) -or $line -match '不存在或缺少参数|当前命令执行错误|参数.+请填写|配置文件.+不存在|请选择一个要打包的项目|项目.+(?:不存在，请先导入|不支持打包)') {
            throw ('HBuilderX CLI 执行失败：' + $line.Trim())
        }
    }

    if ($ExitCode -ne 0) {
        throw ('HBuilderX CLI 执行失败（退出码 ' + $ExitCode + '）：' + ($Lines -join "`n"))
    }
}

# 从本地 App 资源编译输出识别失败；Lines 为本轮编译或提交日志。
function Assert-MobileAppCompilation {
    param([string[]]$Lines)

    foreach ($line in $Lines) {
        if ($line -match 'Invalid value .+ for option .*output\.format|Build failed with errors|编译失败') {
            throw ('HBuilderX App 编译失败：' + $line.Trim())
        }
    }
}

# 校验本轮提交结果，兼容 CLI 返回成功码但提交失败的情况；Lines 为提交日志，ExitCode 为 CLI 退出码。
function Assert-MobileCloudPackSubmission {
    param(
        [string[]]$Lines,
        [int]$ExitCode
    )

    Assert-MobileAppCompilation -Lines $Lines

    foreach ($line in $Lines) {
        if ($line -match '云端服务器返回错误\s*[:：]|你今天已打包很多次了|打包次数不足|未检测到.*HBuilderX') {
            $message = [Net.WebUtility]::HtmlDecode(($line -replace '<br\s*/?>', "`n" -replace '<[^>]+>', ''))

            throw ('HBuilderX 未成功提交本轮云打包：' + $message.Trim())
        }
    }

    if ($ExitCode -ne 0) {
        throw 'HBuilderX 云打包未成功，请检查上方日志及 HBuilderX 登录、云端证书和打包额度。'
    }

    Assert-MobileCloudCliResult -Lines $Lines -ExitCode $ExitCode
}

# 从状态查询中筛选本轮 Android 任务；Lines 为 CLI 输出，StartedAt 为本轮开始时间。
function Get-MobileCloudPackResult {
    param(
        [string[]]$Lines,
        [datetime]$StartedAt
    )

    $candidates = @()
    $earliestTime = $StartedAt.AddTicks(-($StartedAt.Ticks % [TimeSpan]::TicksPerSecond))

    foreach ($line in $Lines) {
        if ($line -notmatch '时间:\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\s+类型:\s*Android') {
            continue
        }

        $taskTime = [datetime]::ParseExact($Matches[1], 'yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)

        if ($taskTime -lt $earliestTime) {
            continue
        }

        $state = 'pending'
        $downloadUrl = $null

        if ($line -match '打包失败|已取消|打包取消') {
            $state = 'failed'
        } elseif ($line -match '打包成功' -and $line -match '下载地址\s*[:：]\s*(https?://[^\s<>"''（）()]+)') {
            $state = 'completed'
            $downloadUrl = $Matches[1]
        }

        $candidates += [pscustomobject]@{ Time = $taskTime; State = $state; Url = $downloadUrl; Message = $line.Trim() }
    }

    # 按开始时间选第一轮新任务，不用历史成功记录替代本轮仍在排队的任务。
    return $candidates | Sort-Object Time | Select-Object -First 1
}

# 有界执行 CLI 并校验输出；CliPath 为程序路径，Arguments 为 CLI 参数，TimeoutSeconds 限制等待，ShowOutput 输出完整日志。
function Invoke-MobileCloudCli {
    param(
        [string]$CliPath,
        [string]$Arguments,
        [int]$TimeoutSeconds = 30,
        [switch]$ShowOutput
    )

    $startInfo = New-Object Diagnostics.ProcessStartInfo
    $startInfo.FileName = $CliPath
    $startInfo.Arguments = $Arguments
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $startInfo.StandardOutputEncoding = New-Object Text.UTF8Encoding($false)
    $startInfo.StandardErrorEncoding = New-Object Text.UTF8Encoding($false)
    $process = New-Object Diagnostics.Process
    $process.StartInfo = $startInfo

    try {
        [void]$process.Start()

        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()

        if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
            $process.Kill()

            throw 'HBuilderX CLI 响应超时。'
        }

        $output = $stdout.GetAwaiter().GetResult()
        $errorOutput = $stderr.GetAwaiter().GetResult()

        $lines = @((($output + "`n" + $errorOutput) -split '\r?\n'))

        if ($ShowOutput) {
            foreach ($line in $lines) {
                if ($line) {
                    Write-Host $line
                }
            }

            Assert-MobileAppCompilation -Lines $lines
        }

        Assert-MobileCloudCliResult -Lines $lines -ExitCode $process.ExitCode

        return $lines
    } finally {
        $process.Dispose()
    }
}

# 判断启动期间可恢复的 CLI 错误；Message 为已校验的命令错误，不包含打包提交。
function Test-MobileCloudInitializationError {
    param([string]$Message)

    return (Test-MobileCloudConnectionError -Message $Message) -or $Message -match '不存在或缺少参数|client verify|超时|timed?\s*out|timeout'
}

# 复用现有 IDE 并等待项目就绪；CliPath、ProjectPath 指定目标，Reconnect 要求先执行 cli open，TimeoutSeconds 限制等待。
function Wait-MobileCloudIdeReady {
    param([string]$CliPath, [string]$ProjectPath, [int]$TimeoutSeconds = 300, [switch]$Reconnect)

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)

    if (-not $Reconnect) {
        try {
            $remainingSeconds = [Math]::Max(1, [int][Math]::Ceiling(($deadline - (Get-Date)).TotalSeconds))
            Invoke-MobileCloudCli -CliPath $CliPath -Arguments 'project list' -TimeoutSeconds ([Math]::Min(30, $remainingSeconds)) | Out-Null

            Write-Host '已连接现有 HBuilderX，沿用当前登录和项目配置。'
        } catch {
            if (-not (Test-MobileCloudInitializationError -Message $_.Exception.Message)) {
                throw
            }

            $Reconnect = $true
        }
    }

    if ($Reconnect) {
        Write-Host '正在通过 CLI 连接 HBuilderX，等待项目就绪…'

        try {
            $remainingSeconds = [Math]::Max(1, [int][Math]::Ceiling(($deadline - (Get-Date)).TotalSeconds))
            Invoke-MobileCloudCli -CliPath $CliPath -Arguments 'open' -TimeoutSeconds ([Math]::Min(30, $remainingSeconds)) | Out-Null
        } catch {
            if (-not (Test-MobileCloudInitializationError -Message $_.Exception.Message)) {
                throw
            }

            # open 超时不代表 IDE 启动失败；只等待现有实例，不再次启动或提交打包。
            Write-Host 'HBuilderX 仍在初始化，继续等待项目就绪…'
        }
    }

    do {
        try {
            $remainingSeconds = [Math]::Max(1, [int][Math]::Ceiling(($deadline - (Get-Date)).TotalSeconds))
            Invoke-MobileCloudCli -CliPath $CliPath -Arguments ('project open --path "' + $ProjectPath + '"') -TimeoutSeconds ([Math]::Min(30, $remainingSeconds)) | Out-Null

            return
        } catch {
            if (-not (Test-MobileCloudInitializationError -Message $_.Exception.Message)) {
                throw
            }

            if ((Get-Date) -ge $deadline) {
                throw ('等待 HBuilderX 启动和项目导入超时，未提交云打包。' + "`n" + $_.Exception.Message)
            }

            Start-Sleep -Seconds 2
        }
    } while ($true)
}

function Read-MobileCloudPackStatus {
    param([string]$CliPath, [string]$ProjectPath, [int]$TimeoutSeconds = 30)

    return Invoke-MobileCloudCli -CliPath $CliPath -Arguments ('pack status --project "' + $ProjectPath + '"') -TimeoutSeconds $TimeoutSeconds
}

# 只读查询确认打包插件已注册；CliPath、ProjectPath 指定目标，TimeoutSeconds 限制初始化等待。
function Wait-MobileCloudPackReady {
    param([string]$CliPath, [string]$ProjectPath, [int]$TimeoutSeconds = 300)

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    $announced = $false

    do {
        try {
            $remainingSeconds = [Math]::Max(1, [int][Math]::Ceiling(($deadline - (Get-Date)).TotalSeconds))
            Read-MobileCloudPackStatus -CliPath $CliPath -ProjectPath $ProjectPath -TimeoutSeconds ([Math]::Min(30, $remainingSeconds)) | Out-Null

            return
        } catch {
            if (-not (Test-MobileCloudInitializationError -Message $_.Exception.Message)) {
                throw
            }

            if ((Get-Date) -ge $deadline) {
                throw ('等待 HBuilderX 打包插件初始化超时，未提交云打包。请确认 uni-app 编译插件已启用。' + "`n" + $_.Exception.Message)
            }

            if (-not $announced) {
                Write-Host '正在等待 HBuilderX 完成打包插件初始化…'

                $announced = $true
            }

            Start-Sleep -Seconds 2
        }
    } while ($true)
}

# 等待本轮云端结果；CliPath、ProjectPath 指定查询目标，StartedAt 排除旧包，TimeoutSeconds 限制等待。
function Wait-MobileCloudPackResult {
    param(
        [string]$CliPath,
        [string]$ProjectPath,
        [datetime]$StartedAt,
        [int]$TimeoutSeconds = 1200
    )

    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)

    do {
        $lines = Read-MobileCloudPackStatus -CliPath $CliPath -ProjectPath $ProjectPath
        $result = Get-MobileCloudPackResult -Lines $lines -StartedAt $StartedAt

        if ($result -and $result.State -eq 'completed') {
            return $result
        }

        if ($result -and $result.State -eq 'failed') {
            throw ('本轮云打包未成功：' + $result.Message)
        }

        if ((Get-Date) -ge $deadline) {
            throw '等待本轮 APK 下载地址超时，请在 HBuilderX 中查看打包状态；没有下载旧安装包。'
        }

        Write-Host '本轮 APK 尚未生成，20 秒后再查询…'

        Start-Sleep -Seconds 20
    } while ($true)
}

# 下载并校验 APK 后原子保存；Url 为本轮下载地址，Destination 为桌面目标文件，失败时清理临时文件。
function Save-MobileCloudApk {
    param(
        [string]$Url,
        [string]$Destination
    )

    $downloadUri = $null

    if (-not [Uri]::TryCreate($Url, [UriKind]::Absolute, [ref]$downloadUri) -or $downloadUri.Scheme -ne 'https') {
        throw '云端返回的 APK 下载地址无效，需要 HTTPS 地址。'
    }

    if (Test-Path -LiteralPath $Destination) {
        throw ('目标安装包已存在，没有覆盖：' + $Destination)
    }

    $partialPath = $Destination + '.' + [Guid]::NewGuid().ToString('N') + '.partial'
    $previousProtocol = [Net.ServicePointManager]::SecurityProtocol
    $ProgressPreference = 'SilentlyContinue'

    try {
        [Net.ServicePointManager]::SecurityProtocol = $previousProtocol -bor [Net.SecurityProtocolType]::Tls12

        Invoke-WebRequest -UseBasicParsing -Uri $downloadUri -OutFile $partialPath -TimeoutSec 300 | Out-Null

        Add-Type -AssemblyName System.IO.Compression.FileSystem

        $archive = [IO.Compression.ZipFile]::OpenRead($partialPath)

        try {
            if (-not $archive.GetEntry('AndroidManifest.xml')) {
                throw '下载内容不是有效的 Android 安装包。'
            }
        } finally {
            $archive.Dispose()
        }

        [IO.File]::Move($partialPath, $Destination)

        return $Destination
    } finally {
        [Net.ServicePointManager]::SecurityProtocol = $previousProtocol

        if (Test-Path -LiteralPath $partialPath -PathType Leaf) {
            Remove-Item -LiteralPath $partialPath
        }
    }
}
