param(
    [ValidateSet('Prepare', 'Stop', 'Install', 'Uninstall')][string]$Action,
    [Parameter(Mandatory = $true)][string]$Workspace,
    [string]$ConfigDirectory,
    [ValidateSet('0', '1')][string]$KeepConfig = '1',
    [string]$ResultFile,
    [string]$ProgressDirectory,
    [string]$CompletionFile,
    [int]$InstallerPid,
    [switch]$UnicodeLog,
    [string]$StartedFile,
    [switch]$FunctionsOnly
)

# Adapt every PowerShell stream for nsExec without changing native program decoding.
if ($UnicodeLog) {
    if ($StartedFile) { [IO.File]::WriteAllText($StartedFile, 'relay') }
    $arguments = foreach ($entry in $PSBoundParameters.GetEnumerator()) {
        if ($entry.Key -ne 'UnicodeLog') {
            if ($entry.Value -is [Management.Automation.SwitchParameter]) {
                "'" + $entry.Key + "' = `$" + $entry.Value.IsPresent.ToString().ToLowerInvariant()
            } else {
                "'" + $entry.Key + "' = '" + ([string]$entry.Value).Replace("'", "''") + "'"
            }
        }
    }

    $command = "`$workerParameters = @{ " + ($arguments -join '; ') + " }; & '" + $PSCommandPath.Replace("'", "''") + "' @workerParameters; exit `$LASTEXITCODE"
    $bootstrap = Join-Path ([IO.Path]::GetTempPath()) ('coder-native-log-' + [Guid]::NewGuid().ToString('N') + '.ps1')
    $ErrorActionPreference = 'Stop'
    $logWriter = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), [Text.Encoding]::Unicode)
    $logWriter.AutoFlush = $true
    $worker = New-Object Diagnostics.Process
    $worker.StartInfo.FileName = Join-Path $PSHOME 'powershell.exe'
    $worker.StartInfo.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $bootstrap + '"'
    $worker.StartInfo.UseShellExecute = $false
    $worker.StartInfo.CreateNoWindow = $true
    $worker.StartInfo.RedirectStandardOutput = $true
    $worker.StartInfo.RedirectStandardError = $true
    $worker.StartInfo.StandardOutputEncoding = New-Object Text.UTF8Encoding($false)
    $worker.StartInfo.StandardErrorEncoding = New-Object Text.UTF8Encoding($false)

    $workerStarted = $false
    try {
        [IO.File]::WriteAllText($bootstrap, $command, [Text.Encoding]::UTF8)
        $workerStarted = $worker.Start()
        $readers = @($worker.StandardOutput, $worker.StandardError)
        $buffers = @((New-Object char[] 1024), (New-Object char[] 1024))
        $pending = @($readers[0].ReadAsync($buffers[0], 0, 1024), $readers[1].ReadAsync($buffers[1], 0, 1024))
        $exitDrain = $null

        while ($null -ne $pending[0] -or $null -ne $pending[1]) {
            # Background services can retain pipe handles after the installer worker exits.
            # Drain buffered output briefly, then trust the worker's actual exit code.
            if ($worker.HasExited) {
                if ($null -eq $exitDrain) { $exitDrain = [Diagnostics.Stopwatch]::StartNew() }
                if ($exitDrain.ElapsedMilliseconds -ge 250) { break }
            }

            $received = $false

            for ($index = 0; $index -lt $pending.Count; $index++) {
                if ($null -ne $pending[$index] -and $pending[$index].IsCompleted) {
                    $received = $true
                    $count = $pending[$index].GetAwaiter().GetResult()

                    if ($count -eq 0) {
                        $pending[$index] = $null
                    } else {
                        $logWriter.Write($buffers[$index], 0, $count)
                        $pending[$index] = $readers[$index].ReadAsync($buffers[$index], 0, 1024)
                    }
                }
            }

            if (-not $received) { Start-Sleep -Milliseconds 10 }
        }

        $worker.WaitForExit()

        # The wizard can bypass the log relay after an OS startup failure, before the script entered.
        if ($worker.ExitCode -eq -1073741801 -and $StartedFile -and [IO.File]::ReadAllText($StartedFile) -eq 'relay') { exit 2 }
        exit $worker.ExitCode
    } catch {
        $logWriter.WriteLine($_.Exception.Message)
        $reason = $_.Exception.GetBaseException()
        if (-not $workerStarted -and $StartedFile -and $reason -is [ComponentModel.Win32Exception] -and
            $reason.NativeErrorCode -in @(8, 14, 1455)) { exit 2 }
        exit 1
    } finally {
        $worker.Dispose()
        $logWriter.Dispose()

        if (Test-Path -LiteralPath $bootstrap) { Remove-Item -LiteralPath $bootstrap -Force }
    }
}

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$Workspace = [IO.Path]::GetFullPath($Workspace).TrimEnd('\')

if (-not $ConfigDirectory) {
    $ConfigDirectory = $env:CODER_CONFIG_DIR
}

if (-not $ConfigDirectory) {
    $ConfigDirectory = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.coder'
}

$ConfigDirectory = [IO.Path]::GetFullPath($ConfigDirectory).TrimEnd('\')

# Test exact directory boundaries; adjacent names must never match.
# Path is a candidate system path; Root is the installation directory.
function Test-NativeInstallerPath {
    param([string]$Path, [string]$Root)

    if (-not $Path -or -not [IO.Path]::IsPathRooted($Path)) { return $false }
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')

    return $full.Equals($Root, [StringComparison]::OrdinalIgnoreCase) -or $full.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)
}

# Validate a dedicated installation directory before creating or replacing files.
# Target is the selected installation; PrivateDirectory contains user credentials.
function Assert-NativeInstallerTarget {
    param([string]$Target, [string]$PrivateDirectory)

    $homeDirectory = [Environment]::GetFolderPath('UserProfile')

    if ([IO.Path]::GetPathRoot($Target).TrimEnd('\') -eq $Target -or
        $Target -eq $homeDirectory -or (Test-NativeInstallerPath $homeDirectory $Target) -or
        (Test-NativeInstallerPath $Target $PrivateDirectory) -or (Test-NativeInstallerPath $PrivateDirectory $Target)) {
        throw '请选择独立的 CodeR 安装目录，不能使用磁盘根目录、用户目录或个人配置目录。'
    }

    $ancestor = $Target

    while ($ancestor) {
        if (Test-Path -LiteralPath $ancestor) {
            $item = Get-Item -LiteralPath $ancestor -Force

            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw '安装目录不能经过符号链接或目录联接。'
            }
        }

        $parent = Split-Path -Parent $ancestor

        if (-not $parent -or $parent -eq $ancestor) { break }
        $ancestor = $parent
    }

    if (Test-Path -LiteralPath $Target) {
        if (-not (Test-Path -LiteralPath $Target -PathType Container)) { throw '安装路径不是目录。' }
        $contents = @(Get-ChildItem -LiteralPath $Target -Force)

        if ($contents.Count -gt 0) {
            if ($Action -in @('Prepare', 'Stop') -and (Read-NativeInstallRecord (Join-Path $Target '.coder-install.lock')).nativeInstaller -eq $true) { return }

            $manifest = Join-Path $Target 'package.json'

            if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) { throw '目标目录不为空，请选择空目录或已有的 CodeR 安装目录。' }
            $metadata = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json

            if ($metadata.name -notin @('coder', 'coder-release') -or
                -not (Test-Path -LiteralPath (Join-Path $Target 'Start-CodeR.vbs')) -or
                -not (Test-Path -LiteralPath (Join-Path $Target 'scripts\delivery-files.json'))) {
                throw '目标目录不是完整的 CodeR 安装，未覆盖其中的文件。'
            }
        }
    }
}

# Read the local transaction marker without following links.
# Path is either the install lock or the pending startup record.
function Read-NativeInstallRecord {
    param([string]$Path)

    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if (-not $item) { return $null }
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw '安装记录路径异常，请检查安装目录。'
    }

    return Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
}

# Reject a live writer. A process started after the record was written reused its PID.
# Path identifies the marker belonging to this installation.
function Assert-NativeInstallInactive {
    param([string]$Path)

    if (-not (Test-Path -LiteralPath $Path)) { return }
    $record = Read-NativeInstallRecord $Path
    if (-not ($record.pid -is [int] -or $record.pid -is [long]) -or $record.pid -le 0 -or $record.pid -gt [int]::MaxValue) {
        throw '无法确认上次安装是否已退出，请关闭 CodeR 后重试。'
    }

    $owner = Get-Process -Id $record.pid -ErrorAction SilentlyContinue
    if (-not $owner) { return }

    try {
        $written = [IO.File]::GetLastWriteTimeUtc($Path)
        if (-not $owner.HasExited -and $owner.StartTime.ToUniversalTime() -le $written) {
            throw 'CodeR 正在安装，请等待当前操作结束。'
        }
    } finally {
        $owner.Dispose()
    }
}

# Keep startup out while the wizard replaces program files.
# Target is the verified install directory; WizardPid owns the lock through extraction.
function Start-NativeInstallerOverwrite {
    param([string]$Target, [int]$WizardPid)

    $lock = Join-Path $Target '.coder-install.lock'
    $health = Join-Path $Target '.coder-install-health.json'
    Assert-NativeInstallInactive $lock
    Assert-NativeInstallInactive $health
    if (-not $WizardPid) {
        Stop-NativeInstallerRunningCodeR $Target
        return
    }

    [void][IO.Directory]::CreateDirectory($Target)
    $attempt = [Guid]::NewGuid().ToString('N')
    $temporary = Join-Path $Target ('.coder-install-' + $attempt + '.next')
    $previous = $temporary + '.previous'

    try {
        [IO.File]::WriteAllText($temporary, ('{"pid":' + $WizardPid + ',"nativeInstaller":true,"attempt":"' + $attempt + '"}'))
        $replacingInterrupted = [IO.File]::Exists($lock)
        Assert-NativeInstallInactive $lock
        Assert-NativeInstallInactive $health
        if ($replacingInterrupted) {
            [IO.File]::Replace($temporary, $lock, $previous)
        } else {
            [IO.File]::Move($temporary, $lock)
        }
    } finally {
        [IO.File]::Delete($temporary)
    }

    try {
        Stop-NativeInstallerRunningCodeR $Target
        [IO.File]::Delete($previous)
    } catch {
        # Extraction has not started. Roll back only the lock owned by this attempt.
        $record = Read-NativeInstallRecord $lock
        if ($record.nativeInstaller -eq $true -and $record.attempt -eq $attempt) {
            if ([IO.File]::Exists($previous)) {
                [IO.File]::Replace($previous, $lock, [Management.Automation.Language.NullString]::Value)
            } else {
                [IO.File]::Delete($lock)
            }
        }
        throw
    }
}

# Stop only this installation's service processes and their existing descendants.
# Target is the verified installation boundary.
function Stop-NativeInstallerServices {
    param([string]$Target)

    $snapshot = @(Get-CimInstance Win32_Process)
    $owned = New-Object 'Collections.Generic.HashSet[int]'
    $serviceProcesses = New-Object 'Collections.Generic.HashSet[int]'
    $processesById = @{}
    $entries = @('apps\pc-agent\app\main.mjs', 'apps\pc-agent\src\main.ts', 'scripts\release-web.mjs', 'scripts\start-release-web.mjs', 'scripts\start-workspace-services.mjs', 'scripts\installer-server.mjs', 'scripts\start-agent.ps1', 'scripts\start-mobile-chrome.ps1')
    $petEntries = @(
        (Join-Path $Target 'scripts\desktop-pet\windows.ps1'),
        (Join-Path $ConfigDirectory 'desktop-pet\windows.ps1')
    )

    foreach ($service in (Get-CimInstance Win32_Service)) {
        if ($service.ProcessId -gt 0) { [void]$serviceProcesses.Add([int]$service.ProcessId) }
    }

    foreach ($process in $snapshot) {
        $processesById[[int]$process.ProcessId] = $process
    }

    foreach ($process in $snapshot) {
        if ($process.ProcessId -eq $PID -or $serviceProcesses.Contains([int]$process.ProcessId)) { continue }
        $belongsToInstallation =
            ($process.Name -eq 'node.exe' -and (Test-NativeInstallerPath $process.ExecutablePath $Target))

        if ($process.Name -in @('powershell.exe', 'pwsh.exe')) {
            foreach ($entry in $petEntries) {
                $entryPath = [regex]::Escape($entry).Replace('\\', '[\\/]')

                if ($process.CommandLine -match ('\s-File\s+"?' + $entryPath + '(?:["\s]|$)')) { $belongsToInstallation = $true }
            }
        }

        if ($process.Name -in @('node.exe', 'powershell.exe', 'pwsh.exe', 'wscript.exe', 'cscript.exe')) {
            foreach ($entry in $entries) {
                $entryPath = [regex]::Escape((Join-Path $Target $entry)).Replace('\\', '[\\/]')

                if ($process.CommandLine -match ('(?:^|["\s])' + $entryPath + '(?:["\s]|$)')) { $belongsToInstallation = $true }
            }
        }

        if ($belongsToInstallation -and $process.CreationDate) { [void]$owned.Add([int]$process.ProcessId) }
    }

    do {
        $added = $false

        foreach ($process in $snapshot) {
            if ($process.ProcessId -ne $PID -and $owned.Contains([int]$process.ParentProcessId)) {
                $parent = $processesById[[int]$process.ParentProcessId]

                # Windows retains historical parent PIDs; never adopt an older or unverifiable process.
                # Registered services belong to the service manager, not this application's child tree.
                if (-not $process.ExecutablePath -or -not $process.CreationDate -or
                    $process.CreationDate -lt $parent.CreationDate -or
                    $serviceProcesses.Contains([int]$process.ProcessId)) { continue }

                if ($owned.Add([int]$process.ProcessId)) { $added = $true }
            }
        }
    } while ($added)

    foreach ($processId in $owned) {
        $original = $processesById[$processId]
        $running = $null

        try {
            $running = Get-Process -Id $processId -ErrorAction SilentlyContinue

            if (-not $running) { continue }
            # Pin the process handle before rechecking identity so a reused PID cannot be killed.
            [void]$running.Handle
            $current = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $processId)

            if ($current -and $current.CreationDate -eq $original.CreationDate) {
                Stop-Process -InputObject $running -Force -ErrorAction Stop

                if (-not $running.WaitForExit(15000)) { throw '进程停止超时。' }
            }
        } catch {
            $current = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $processId)

            # Stopping a parent can finish its children before their own stop requests arrive.
            if ($current -and $current.CreationDate -eq $original.CreationDate) {
                $reason = $_.Exception.GetBaseException()
                $message = '无法停止此安装的 ' + $original.Name + '（PID ' + $processId + '）：' + $_.Exception.Message
                if ($reason -is [UnauthorizedAccessException] -or
                    ($reason -is [ComponentModel.Win32Exception] -and $reason.NativeErrorCode -eq 5)) {
                    throw [UnauthorizedAccessException]::new($message + '。请关闭此进程，或以管理员身份重新运行安装程序。')
                }
                throw $message
            }
        } finally {
            if ($running) { $running.Dispose() }
        }
    }
}

function Wait-NativeInstallerRuntimeWritable {
    param([string]$Target)

    $sharing = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete

    foreach ($relativePath in @('runtime\node\node.exe', 'runtime\frpc\frpc.exe')) {
        $file = Join-Path $Target $relativePath
        $name = Split-Path -Leaf $file

        for ($attempt = 0; $attempt -lt 20; $attempt++) {
            try {
                [IO.File]::Open($file, [IO.FileMode]::Open, [IO.FileAccess]::Write, $sharing).Dispose()
                break
            } catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] {
                break
            } catch [IO.IOException] {
                $code = $_.Exception.GetBaseException().HResult -band 0xffff
                if ($code -notin @(32, 33)) { throw }
                if ($attempt -eq 19) {
                    throw [IO.IOException]::new($name + ' 仍被占用，尚未覆盖程序文件。请关闭占用它的程序后重试。', 0x80070020)
                }
                if ($attempt -in @(0, 5, 10)) { Stop-NativeInstallerServices $Target }
                Start-Sleep -Milliseconds 250
            } catch [UnauthorizedAccessException] {
                throw [UnauthorizedAccessException]::new('没有权限覆盖 ' + $name + '，尚未覆盖程序文件。')
            }
        }
    }
}

# Check the current token before requesting administrator access for the shutdown step.
function Test-NativeInstallerAdministrator {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = New-Object Security.Principal.WindowsPrincipal($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

# Close CodeR before extraction, including a boot agent hidden from the desktop caller.
# Target is the verified installation directory used by this attempt.
function Stop-NativeInstallerRunningCodeR {
    param([string]$Target)

    try {
        Stop-NativeInstallerServices $Target
        Wait-NativeInstallerRuntimeWritable $Target
        return
    } catch {
        $reason = $_.Exception.GetBaseException()
        $sharingViolation = $reason -is [IO.IOException] -and ($reason.HResult -band 0xffff) -in @(32, 33)
        if ((-not $sharingViolation -and $reason -isnot [UnauthorizedAccessException]) -or (Test-NativeInstallerAdministrator)) { throw }
    }

    Write-Output '正在关闭后台运行的 CodeR。如有 Windows 权限提示，请确认后继续安装。'
    $arguments = '-NoProfile -ExecutionPolicy Bypass -File "{0}" -Action Stop -Workspace "{1}" -ConfigDirectory "{2}"' -f $PSCommandPath, $Target, $ConfigDirectory

    try {
        $worker = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -PassThru
    } catch {
        $reason = $_.Exception.GetBaseException()
        if ($reason -is [ComponentModel.Win32Exception] -and $reason.NativeErrorCode -eq 1223) {
            throw '已取消关闭后台 CodeR 所需的 Windows 权限确认，尚未覆盖程序文件。'
        }
        throw
    }

    try {
        $worker.WaitForExit()
        if ($worker.ExitCode -ne 0) { throw '后台 CodeR 未能关闭，尚未覆盖程序文件。请关闭 CodeR 后重试。' }
    } finally {
        $worker.Dispose()
    }

    Wait-NativeInstallerRuntimeWritable $Target
}

# Mirror existing setup phases into the native installer's UTF-16 handoff files.
# State is the current setup phase; Directory is private to this installer attempt.
function Write-NativeSetupProgress {
    param($State, [string]$Directory)

    $percentages = @(35, 40, 45, 65, 85, 97, 99)
    $step = [Math]::Max(0, [Math]::Min(6, [int]$State.step))
    $key = [string]$State.step + ':' + $State.detail

    if ($script:nativePhaseKey -ne $key) {
        $script:nativePhaseKey = $key
        $script:nativePhaseStarted = [DateTime]::UtcNow
    }

    $elapsed = [DateTime]::UtcNow - $script:nativePhaseStarted
    $detail = [string]$State.detail

    if ($State.status -eq 'running') { $detail += (' · {0:00}:{1:00}' -f [Math]::Floor($elapsed.TotalMinutes), $elapsed.Seconds) }
    Write-NativeInstallerFile (Join-Path $Directory 'coder-progress-detail.txt') $detail
    Write-NativeInstallerFile (Join-Path $Directory 'coder-progress-value.txt') ([string]$percentages[$step])
}

# Publish actual uninstall phases; only confirmed removal may reach 100 percent.
# State is the local uninstall service response; Directory belongs to this native attempt.
function Write-NativeUninstallProgress {
    param($State, [string]$Directory)

    $percentages = @{ preparing = 5; stopping = 15; removing = 60; configuration = 85; completed = 100 }
    $status = [string]$State.status

    if (-not $percentages.ContainsKey($status) -and $status -ne 'failed') { throw '卸载进度状态无效。' }
    Write-NativeInstallerFile (Join-Path $Directory 'coder-progress-status.txt') $status

    if ($status -ne 'failed') { Write-NativeInstallerFile (Join-Path $Directory 'coder-progress-value.txt') ([string]$percentages[$status]) }
}

# Read an atomic JSON snapshot without preventing the setup process from replacing it.
# Path is the attempt-owned progress file; AllowPending defers transient polling conflicts.
function Read-NativeSetupProgress {
    param([string]$Path, [switch]$AllowPending)

    for ($attempt = 0; $attempt -lt 10; $attempt++) {
        $stream = $null
        $reader = $null

        try {
            $sharing = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
            $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $sharing)
            $reader = New-Object IO.StreamReader($stream, [Text.Encoding]::UTF8, $true)

            return $reader.ReadToEnd() | ConvertFrom-Json
        } catch [IO.IOException] {
            $code = $_.Exception.GetBaseException().HResult -band 0xffff

            if ($AllowPending -and $code -in @(2, 32, 33)) {
                return $null
            }

            if ($code -notin @(32, 33) -or $attempt -eq 9) { throw }
        } finally {
            if ($reader) { $reader.Dispose() }
            if ($stream) { $stream.Dispose() }
        }

        Start-Sleep -Milliseconds 50
    }
}

# Publish complete Unicode records so the native UI never observes a partial write.
# Path is an owned handoff or install record; Value and Encoding describe its contents.
function Write-NativeInstallerFile {
    param([string]$Path, [string]$Value, [Text.Encoding]$Encoding = [Text.Encoding]::Unicode)

    $temporary = $Path + '.next'

    try {
        [IO.File]::WriteAllText($temporary, $Value, $Encoding)

        for ($attempt = 0; $attempt -lt 100; $attempt++) {
            try {
                if (Test-Path -LiteralPath $Path) {
                    [IO.File]::Replace($temporary, $Path, [Management.Automation.Language.NullString]::Value)
                } else {
                    [IO.File]::Move($temporary, $Path)
                }

                return
            } catch [IO.IOException] {
                $code = $_.Exception.GetBaseException().HResult -band 0xffff

                if ($code -notin @(32, 33) -or $attempt -eq 99) { throw }
                Start-Sleep -Milliseconds 50
            }
        }
    } finally {
        if (Test-Path -LiteralPath $temporary -PathType Leaf) { Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue }
    }
}

if ($FunctionsOnly) { return }

$nativeExitCode = 1

try {
    if ($StartedFile) { [IO.File]::WriteAllText($StartedFile, 'worker') }
    if ($ProgressDirectory) { Write-NativeInstallerFile (Join-Path $ProgressDirectory 'coder-process.txt') ([string]$PID) }
    Assert-NativeInstallerTarget $Workspace $ConfigDirectory

    if ($Action -eq 'Prepare') {
        Start-NativeInstallerOverwrite $Workspace $InstallerPid

        $nativeExitCode = 0
        exit 0
    }

    if ($Action -eq 'Stop') {
        Stop-NativeInstallerServices $Workspace
        Wait-NativeInstallerRuntimeWritable $Workspace

        $nativeExitCode = 0
        exit 0
    }

    if ($Action -eq 'Install') {
        $lock = Join-Path $Workspace '.coder-install.lock'
        $health = Join-Path $Workspace '.coder-install-health.json'
        if ($InstallerPid) {
            $record = Read-NativeInstallRecord $lock
            if ($record.nativeInstaller -ne $true -or $record.pid -ne $InstallerPid) { throw '覆盖安装记录已变化，请重新运行安装程序。' }

            # The files are in place. Allow service startup while retaining the pending install marker.
            Write-NativeInstallerFile $health ('{"pid":' + $PID + ',"nativeInstaller":true}') ([Text.UTF8Encoding]::new($false))
            [IO.File]::Delete($lock)
        }

        $env:CODER_CONFIG_DIR = $ConfigDirectory
        $env:CODER_WINDOWS_OFFLINE_INSTALL = '1'
        $progress = Join-Path ([IO.Path]::GetTempPath()) ('coder-native-setup-' + [Guid]::NewGuid().ToString('N') + '.json')
        $setupProcessExit = 0

        try {
            if ($ProgressDirectory) {
                $entry = (Join-Path $Workspace 'scripts\first-start.ps1').Replace("'", "''")
                $escapedProgress = $progress.Replace("'", "''")
                $command = "`$ErrorActionPreference = 'Stop'; try { `$global:LASTEXITCODE = 0; & '$entry' -NoBrowser -ProgressFile '$escapedProgress'; exit `$LASTEXITCODE } catch { Write-Error `$_; exit 1 }"
                $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
                $process = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', $encoded) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $ProgressDirectory 'coder-setup-output.txt') -RedirectStandardError (Join-Path $ProgressDirectory 'coder-setup-error.txt')
                # Retain the handle before polling; Windows PowerShell otherwise loses the exit code.
                [void]$process.Handle

                try {
                    do {
                        $current = Read-NativeSetupProgress $progress -AllowPending

                        if ($null -ne $current) {
                            Write-NativeSetupProgress $current $ProgressDirectory
                        }

                        [void]$process.WaitForExit(250)
                    } while (-not $process.HasExited)

                    $process.WaitForExit()
                    $setupProcessExit = $process.ExitCode
                } finally {
                    # A failed progress handoff must not allow retry while setup still owns its mutex.
                    $process.WaitForExit()
                    $process.Dispose()
                }
            } else {
                & (Join-Path $Workspace 'scripts\first-start.ps1') -NoBrowser -ProgressFile $progress | Out-Null
            }

            $state = Read-NativeSetupProgress $progress

            if ($ProgressDirectory) { Write-NativeSetupProgress $state $ProgressDirectory }
            if ($state.status -ne 'completed') { throw $state.detail }
            if ($setupProcessExit -ne 0) { throw '运行环境准备进程异常退出，请检查安装日志。' }
            if ($InstallerPid) {
                [IO.File]::Delete($health)
            }
        } finally {
            if (Test-Path -LiteralPath $progress) { Remove-Item -LiteralPath $progress -Force }
        }

        $nativeExitCode = 0
        exit 0
    }

    if ($Action -eq 'Uninstall') {
        $sessionFile = Join-Path ([IO.Path]::GetTempPath()) ('coder-native-uninstall-' + [Guid]::NewGuid().ToString('N') + '.json')

        try {
            if ($ProgressDirectory) { Write-NativeUninstallProgress ([pscustomobject]@{ status = 'preparing' }) $ProgressDirectory }
            & (Join-Path $Workspace 'runtime\node\node.exe') (Join-Path $Workspace 'scripts\windows-native-uninstall.mjs') $sessionFile $ConfigDirectory

            if ($LASTEXITCODE -ne 0) { throw '无法准备独立卸载进程。' }
            $session = Get-Content -LiteralPath $sessionFile -Raw -Encoding UTF8 | ConvertFrom-Json
            $uri = [Uri]$session.url
            $headers = @{ 'x-coder-uninstall' = $uri.Fragment.TrimStart('#') }
            $origin = $uri.GetLeftPart([UriPartial]::Authority)
            $keep = if ($KeepConfig -eq '1') { 'true' } else { 'false' }
            Invoke-RestMethod -Uri ($origin + '/uninstall') -Method Post -Headers $headers -ContentType 'application/json' -Body ('{"keepConfig":' + $keep + '}') -TimeoutSec 10 | Out-Null
            $deadline = [DateTime]::UtcNow.AddMinutes(5)

            do {
                $state = Invoke-RestMethod -Uri ($origin + '/state') -Headers $headers -TimeoutSec 10

                if ($ProgressDirectory) { Write-NativeUninstallProgress $state $ProgressDirectory }

                if ($state.status -eq 'completed') { $nativeExitCode = 0; exit 0 }
                if ($state.status -eq 'failed') { throw $state.detail }
                Start-Sleep -Milliseconds 250
            } while ([DateTime]::UtcNow -lt $deadline)

            throw '卸载未在五分钟内完成，请检查系统权限及仍在使用的文件。'
        } finally {
            if (Test-Path -LiteralPath $sessionFile) { Remove-Item -LiteralPath $sessionFile -Force }
        }
    }

    throw '未指定安装操作。'
} catch {
    if ($ResultFile) {
        [IO.File]::WriteAllText($ResultFile, $_.Exception.Message, [Text.Encoding]::Unicode)
    }

    Write-Output $_.Exception.Message

    exit 1
} finally {
    if ($CompletionFile) {
        Write-NativeInstallerFile $CompletionFile ([string]$nativeExitCode)
    }
}
