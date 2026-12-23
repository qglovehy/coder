param(
    [Parameter(Mandatory = $true)]
    [string]$NodePath,

    [string]$ChromePath,

    [switch]$AllowLan,

    [switch]$ReuseExisting,

    [string]$StartupUrl,

    [switch]$ConnectLocalAgent,

    [switch]$AllowRecordedStop,

    [switch]$Restart,

    [switch]$NoBrowser,

    [switch]$NoPause,

    [switch]$Stop
)

$ErrorActionPreference = 'Stop'

# Resolve the same migrated configuration directory as the connected agent.
function Open-MobileDebugWindow {
    param([string]$Node, [string]$Chrome, [string]$Url, [string]$Scripts, [switch]$ReplaceWindow)

    if ($Chrome -and (Test-Path -LiteralPath $Chrome -PathType Leaf)) {
        $mode = @(& $Node (Join-Path $Scripts 'desktop-mode.mjs') --debug-window-args)
        if ($LASTEXITCODE -eq 0 -and $mode[0] -eq 'true') {
            if ($ReplaceWindow) {
                $profileArg = $mode | Where-Object { $_.StartsWith('--user-data-dir=') } | Select-Object -First 1
                if ($profileArg) { Close-MobileDebugWindow $Chrome $profileArg }
            }
            try {
                # Start-Process joins arguments with spaces. Keep the profile path intact.
                $windowArgs = @('--app=' + $Url) + @($mode | Select-Object -Skip 1 | ForEach-Object {
                    if ($_ -match '\s') { '"' + $_ + '"' } else { $_ }
                })
                Start-Process -FilePath $Chrome -ArgumentList $windowArgs -ErrorAction Stop
                return
            } catch {
                Write-Warning $_.Exception.Message
            }
        }
        Start-Process -FilePath $Chrome -ArgumentList @('--new-window', $Url)
    } else {
        Start-Process -FilePath $Url
    }
}

# Close the standalone Chrome window belonging to this debug profile in the current desktop session.
function Close-MobileDebugWindow {
    param([string]$Chrome, [string]$ProfileArg)

    $session = (Get-Process -Id $PID).SessionId
    $profileArgument = '(?:^|\s)(?:"' + [regex]::Escape($ProfileArg) + '"|' + [regex]::Escape($ProfileArg) + ')(?:\s|$)'
    $browsers = Get-CimInstance Win32_Process -Filter ("Name = 'chrome.exe' AND SessionId = " + $session)
    foreach ($browser in $browsers) {
        if ($browser.ExecutablePath -ne $Chrome -or $browser.CommandLine -notmatch $profileArgument -or $browser.CommandLine -match '(?:^|\s)--type=') { continue }

        $window = Get-Process -Id $browser.ProcessId -ErrorAction SilentlyContinue
        if ($window -and $window.CloseMainWindow() -and -not $window.WaitForExit(5000)) {
            throw '上一轮调试窗口尚未关闭。'
        }
    }
}

if ($StartupUrl) {
    $startupAddress = [Uri]$StartupUrl

    if ($startupAddress.Scheme -ne 'http' -or $startupAddress.Host -ne '127.0.0.1' -or $startupAddress.Port -lt 9006 -or $startupAddress.Port -gt 65535 -or $startupAddress.UserInfo -or $startupAddress.AbsolutePath -ne '/' -or $startupAddress.Query) {
        throw '首次启动只能打开本机 CodeR 网页。'
    }
}

if (Test-Path -LiteralPath (Join-Path $PSScriptRoot '..\release.json') -PathType Leaf) {
    $releaseArguments = @((Join-Path $PSScriptRoot 'start-release-web.mjs'))

    if ($Stop) { $releaseArguments += '--stop' }
    $webResult = & $NodePath @releaseArguments

    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    if (-not $Stop -and -not $NoBrowser) {
        $webAddress = $webResult | ConvertFrom-Json
        $browserAddress = [UriBuilder]$webAddress.url

        if ($StartupUrl) { $browserAddress.Fragment = ([Uri]$StartupUrl).Fragment.TrimStart('#') }

        Start-Process -FilePath $browserAddress.Uri.AbsoluteUri
    }

    exit 0
}

$mobileWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\apps\mobile'))
$uniCliCandidates = @(
    (Join-Path $mobileWorkspace 'node_modules\@dcloudio\vite-plugin-uni\bin\uni.js'),
    ([IO.Path]::GetFullPath((Join-Path $mobileWorkspace '..\..\node_modules\@dcloudio\vite-plugin-uni\bin\uni.js')))
)
$uniCli = $uniCliCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
$portHelper = Join-Path $PSScriptRoot 'web-port.mjs'
$portResult = & $NodePath $portHelper

if ($LASTEXITCODE -ne 0) { throw '无法读取网页端口。' }
$webPort = ($portResult | ConvertFrom-Json).port
$debugUrl = 'http://127.0.0.1:' + $webPort + '/'
# npm ci 会清空移动端 node_modules，运行中的日志必须放在目录外。
$logDirectory = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\.cache\mobile-chrome-debug'))
$serverProcess = $null
$webMutex = New-Object Threading.Mutex($false, 'Global\CodeRWeb-9006')
$webLockHeld = $false

# Verify a service started by this workspace in session zero without relying on a readable command line.
# Process is the actual owner of the configured TCP listener; PID and creation time must match the launch record.
function Test-RecordedMobileProcess {
    param([object]$Process)

    if ($Process.Name -ne 'node.exe' -or ($Stop -and -not $AllowRecordedStop)) { return $false }

    try {
        $record = Get-Content -LiteralPath (Join-Path $logDirectory 'server.json') -Raw -Encoding UTF8 | ConvertFrom-Json

        if ($record.pid -ne $Process.ProcessId -or $record.workspace -ne $mobileWorkspace -or $record.cli -notin $uniCliCandidates) { return $false }
        # CIM keeps creation time readable for elevated/session-zero services; StartTime may be inaccessible.
        $created = $Process.CreationDate

        if (-not $created) {
            $actual = Get-Process -Id $Process.ProcessId -ErrorAction Stop
            $created = $actual.StartTime
        }

        if (-not $created) { return $false }
        $recorded = [DateTimeOffset]::Parse($record.startedUtc, [Globalization.CultureInfo]::InvariantCulture)
        $difference = $recorded.UtcDateTime - $created.ToUniversalTime()

        # CIM has microsecond precision while the launch record can include 100 ns ticks.
        return [Math]::Abs($difference.Ticks) -lt 10
    } catch {
        return $false
    }
}

# 检查其他解压副本的 H5 是否属于本产品，仅供首次启动复用。
# Process 是监听端口的 Node 进程，命令中的路径必须实际存在并匹配项目清单。
function Test-ReusableMobileProcess {
    param([object]$Process)

    if ($Process.Name -ne 'node.exe' -or $Process.CommandLine -notmatch '(?:^|\s)-p\s+h5(?:\s|$)') { return $false }
    $match = [regex]::Match($Process.CommandLine, '"(?<cli>[A-Za-z]:\\[^"\r\n]+\\node_modules\\@dcloudio\\vite-plugin-uni\\bin\\uni\.js)"|(?<cli>[A-Za-z]:\\[^\s"]+\\node_modules\\@dcloudio\\vite-plugin-uni\\bin\\uni\.js)(?:\s|$)')

    if (-not $match.Success) { return $false }
    $cliPath = $match.Groups['cli'].Value

    if (-not (Test-Path -LiteralPath $cliPath -PathType Leaf)) { return $false }
    $moduleRoot = $cliPath.Substring(0, $cliPath.Length - '\node_modules\@dcloudio\vite-plugin-uni\bin\uni.js'.Length)
    $root = if ($moduleRoot.EndsWith('\apps\mobile', [StringComparison]::OrdinalIgnoreCase)) { [IO.Path]::GetFullPath((Join-Path $moduleRoot '..\..')) } else { $moduleRoot }

    try {
        $manifest = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
        $mobileManifest = Get-Content -LiteralPath (Join-Path $root 'apps\mobile\package.json') -Raw -Encoding UTF8 | ConvertFrom-Json

        return $manifest.name -eq 'coder' -and $mobileManifest.name -eq 'mobile' -and [bool]$mobileManifest.dependencies.'@coder/protocol'
    } catch {
        return $false
    }
}

# 获取本项目的 H5 监听进程；首次启动可复用已验证的副本，停止操作仍严格限制本项目。
function Get-MobileDebugProcess {
    $candidatePort = if ($webPort) { $webPort } else { 9006 }
    $listeners = @(Get-NetTCPConnection -LocalPort $candidatePort -State Listen -ErrorAction SilentlyContinue)

    foreach ($listener in $listeners) {
        $process = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $listener.OwningProcess)

        if ($null -eq $process) {
            continue
        }

        $matchesProject = @($uniCliCandidates | Where-Object { $process.CommandLine -like ('*' + $_ + '*') }).Count -gt 0
        $recordedProcess = $false

        if ($Restart -or $AllowRecordedStop) {
            $recordedProcess = Test-RecordedMobileProcess $process
            $matchesProject = $recordedProcess
        } elseif (-not $matchesProject) {
            $recordedProcess = Test-RecordedMobileProcess $process
            $matchesProject = $recordedProcess -or ($ReuseExisting -and -not $Stop -and (Test-ReusableMobileProcess $process))
        }

        if ($process.Name -ne 'node.exe' -or -not $matchesProject -or ($process.CommandLine -notlike '*-p h5*' -and -not $recordedProcess)) {
            $conflict = New-Object InvalidOperationException ('网页端口被其他应用占用：' + $candidatePort)
            $conflict.Data['CodeRPortBusy'] = $true

            throw $conflict
        }

        return $process
    }

    return $null
}

# 从上次成功端口开始跳过其他应用，停止操作只检查原端口。
# InitialPort 是当前安装已保存的网页端口。
function Select-MobileDebugPort {
    param([int]$InitialPort)

    $webPort = $InitialPort
    $lastPort = [Math]::Min($webPort + 99, 65535)

    while ($true) {
        try {
            $existingProcess = Get-MobileDebugProcess

            return [pscustomobject]@{ Port = $webPort; Process = $existingProcess }
        } catch {
            if ($Stop -or -not $_.Exception.Data['CodeRPortBusy'] -or $webPort -ge $lastPort) { throw }

            $webPort++
        }
    }
}

# 直接访问本机 Vite，避免系统代理干扰就绪检测。
function Test-MobileDebugReady {
    try {
        $request = [Net.HttpWebRequest]::Create($debugUrl + '@vite/client')
        $request.Proxy = $null
        $request.Timeout = 2000
        $response = $request.GetResponse()

        try {
            return [int]$response.StatusCode -eq 200
        }
        finally {
            $response.Dispose()
        }
    }
    catch {
        return $false
    }
}

try {
    try { $webLockHeld = $webMutex.WaitOne(120000) } catch [Threading.AbandonedMutexException] { $webLockHeld = $true }

    if (-not $webLockHeld) { throw '另一个启动流程仍在准备网页服务，请稍后重试。' }

    $selected = Select-MobileDebugPort $webPort
    $webPort = $selected.Port
    $existingProcess = $selected.Process
    $debugUrl = 'http://127.0.0.1:' + $webPort + '/'
    $browserAddress = [UriBuilder]$debugUrl

    if ($StartupUrl) { $browserAddress.Fragment = ([Uri]$StartupUrl).Fragment.TrimStart('#') }
    $browserUrl = $browserAddress.Uri.AbsoluteUri

    if ($ReuseExisting -and $null -ne $existingProcess -and -not $Stop) {
        Write-Host ('复用已运行的 CodeR 网页服务，进程 ID：' + $existingProcess.ProcessId)
    }

    if ($AllowLan -and $null -ne $existingProcess -and -not $Stop) {
        $lanListeners = @(Get-NetTCPConnection -LocalPort $webPort -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalAddress -notin @('127.0.0.1', '::1') })

        if ($lanListeners.Count -eq 0) {
            Write-Warning '现有网页服务仅允许本机访问。本机可继续使用；手机访问前请停止现有 H5 服务，再运行此启动入口。'
        }
    }

    if (($Stop -or $Restart) -and $null -ne $existingProcess) {
        $previousServer = Get-Process -Id $existingProcess.ProcessId -ErrorAction Stop
        Stop-Process -InputObject $previousServer -ErrorAction Stop
        if (-not $previousServer.WaitForExit(5000) -or $null -ne (Get-MobileDebugProcess)) {
            throw '服务仍在运行，请检查是否有其他工具自动重启了 H5 服务。'
        }

        $existingProcess = $null
    }

    if ($Stop) {
        Write-Host 'mobile 调试服务已停止。'
        exit 0
    }

    if (-not $uniCli) {
        throw '缺少 uni-app 调试依赖，请在仓库根目录执行 npm run setup:hbuilder。'
    }

    foreach ($requiredFile in @($NodePath, $uniCli)) {
        if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
            throw ('找不到调试所需文件：' + $requiredFile)
        }
    }

    $env:PATH = (Split-Path -Parent $NodePath) + ';' + $env:PATH
    $Host.UI.RawUI.WindowTitle = 'mobile · Chrome 网页调试'
    if ($null -eq $existingProcess) {
        Write-Host '正在启动 mobile H5，服务将在后台运行。'
    } else {
        Write-Host '正在确认现有 mobile H5 服务是否就绪。'
    }
    Write-Host ('调试地址：' + $debugUrl)

    if ($null -eq $existingProcess) {
        [void][IO.Directory]::CreateDirectory($logDirectory)
        # 与 dev:h5 的 uni -p h5 一致，隐藏进程独立于启动窗口。
        $listenAddress = if ($AllowLan) { '0.0.0.0' } else { '127.0.0.1' }
        $serverProcess = Start-Process -FilePath $NodePath -ArgumentList @(('"' + $uniCli + '"'), '-p', 'h5', '--host', $listenAddress, '--port', [string]$webPort, '--strictPort') -WorkingDirectory $mobileWorkspace -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDirectory 'stdout.log') -RedirectStandardError (Join-Path $logDirectory 'stderr.log') -PassThru
        $record = @{ pid = $serverProcess.Id; startedUtc = $serverProcess.StartTime.ToUniversalTime().ToString('o'); workspace = $mobileWorkspace; cli = $uniCli }
        $recordPath = Join-Path $logDirectory 'server.json'
        $temporaryRecord = $recordPath + '.' + $PID + '.next'
        [IO.File]::WriteAllText($temporaryRecord, ($record | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))

        Move-Item -LiteralPath $temporaryRecord -Destination $recordPath -Force
    }

    $deadline = [DateTime]::UtcNow.AddMinutes(2)

    while ([DateTime]::UtcNow -lt $deadline) {
        if ($null -ne $serverProcess -and $serverProcess.HasExited) {
            throw ('H5 服务启动失败，错误码：' + $serverProcess.ExitCode)
        }

        if (Test-MobileDebugReady) {
            $readyProcess = Get-MobileDebugProcess

            if ($null -ne $readyProcess) {
                & $NodePath $portHelper ([string]$webPort) | Out-Null

                if ($LASTEXITCODE -ne 0) { throw '无法保存网页端口。' }

                if ($ConnectLocalAgent) {
                    $connectionHelper = Join-Path $PSScriptRoot 'first-start-config.mjs'
                    $agentReady = $false
                    while ([DateTime]::UtcNow -lt $deadline) {
                        $probe = & $NodePath $connectionHelper running-agent
                        if ($LASTEXITCODE -ne 0) { throw '无法验证本地调试代理。' }
                        if (($probe | ConvertFrom-Json).running) {
                            $agentReady = $true
                            break
                        }
                        Start-Sleep -Milliseconds 250
                    }
                    if (-not $agentReady) { throw '本地调试代理未就绪，请检查调试代理错误日志。' }
                    $connection = & $NodePath $connectionHelper connection
                    if ($LASTEXITCODE -ne 0) { throw '无法读取本地调试连接。' }
                    $browserUrl = ($connection | ConvertFrom-Json).url
                }

                if (-not $NoBrowser) {
                    try {
                        Open-MobileDebugWindow $NodePath $ChromePath $browserUrl $PSScriptRoot -ReplaceWindow:$Restart
                    } catch {
                        Write-Warning ('无法自动打开浏览器，请手动访问：' + $debugUrl)
                    }
                }
                exit 0
            }
        }

        Start-Sleep -Milliseconds 500
    }

    throw '服务未在两分钟内就绪。'
}
catch {
    if ($null -ne $serverProcess -and -not $serverProcess.HasExited) {
        Stop-Process -Id $serverProcess.Id -ErrorAction SilentlyContinue
    }

    Write-Host ('调试操作失败：' + $_.Exception.Message) -ForegroundColor Red

    if (Test-Path -LiteralPath $logDirectory) {
        Write-Host ('调试日志：' + $logDirectory)
        Get-Content -LiteralPath (Join-Path $logDirectory 'stderr.log') -Tail 30 -ErrorAction SilentlyContinue
    }

    if (-not $NoPause) { Read-Host '按回车关闭窗口' }
    exit 1
}
finally {
    if ($webLockHeld) { $webMutex.ReleaseMutex() }

    $webMutex.Dispose()
}
