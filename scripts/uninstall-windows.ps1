param(
    [Parameter(Mandatory = $true)][string]$Plan,
    [Parameter(Mandatory = $true)][string]$Result,
    [ValidateSet('0', '1')][string]$KeepConfig = '1',
    [switch]$Elevated
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$settings = Get-Content -LiteralPath $Plan -Raw -Encoding UTF8 | ConvertFrom-Json
$workspace = [IO.Path]::GetFullPath($settings.installation.path).TrimEnd('\')
$configurationLocation = [IO.Path]::GetFullPath($settings.configuration.path).TrimEnd('\')
$configuration = if ($settings.configurationPointer) { [IO.Path]::GetFullPath($settings.configurationPointer.anchor).TrimEnd('\') } elseif ($settings.configurationAlias) { [IO.Path]::GetFullPath($settings.configurationAlias.path).TrimEnd('\') } else { $configurationLocation }
$currentSid = $settings.windows.sid

if (-not $currentSid) { $currentSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
$isAdministrator = $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

# Check an actual executable or working directory against the exact installation boundary.
# Path is the absolute system path; Root is the installation or private directory.
function Test-UninstallPath {
    param([string]$Path, [string]$Root)

    if (-not $Path -or -not [IO.Path]::IsPathRooted($Path)) { return $false }
    $full = [IO.Path]::GetFullPath($Path).TrimEnd('\')

    return $full.Equals($Root, [StringComparison]::OrdinalIgnoreCase) -or $full.StartsWith($Root + '\', [StringComparison]::OrdinalIgnoreCase)
}

# Match quoted absolute installation arguments, never an adjacent directory with the same prefix.
# Command is the system command line; Root is the exact allowed installation boundary.
function Test-UninstallCommand {
    param([string]$Command, [string]$Root)

    if (-not $Command) { return $false }
    $escaped = [regex]::Escape($Root).Replace('\\', '[\\/]')

    return $Command -match ('(?:^|["\s])' + $escaped + '(?:[\\/]|["\s]|$)')
}

# Match installed service executables or their fixed entry scripts, never an editor just viewing a project file.
# Process is a Win32_Process record from the current snapshot.
function Test-WorkspaceProcess {
    param($Process)

    if (Test-UninstallPath $Process.ExecutablePath $workspace) { return $true }

    if ($Process.Name -in @('powershell.exe', 'pwsh.exe')) {
        foreach ($entry in @((Join-Path $workspace 'scripts\desktop-pet\windows.ps1'), (Join-Path $configuration 'desktop-pet\windows.ps1'), (Join-Path $configurationLocation 'desktop-pet\windows.ps1'))) {
            $escaped = [regex]::Escape($entry).Replace('\\', '[\\/]')

            if ($Process.CommandLine -match ('\s-File\s+"?' + $escaped + '(?:["\s]|$)')) { return $true }
        }
    }

    $shieldCache = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'CodeR\screen-shield'
    if ($Process.Name -match '^CodeR\.ScreenShield\.[0-9a-f]{16}\.exe$' -and
        (Test-UninstallPath $Process.ExecutablePath $shieldCache) -and
        (Test-UninstallCommand $Process.CommandLine $workspace)) { return $true }

    if ($Process.Name -notin @('node.exe', 'powershell.exe', 'pwsh.exe', 'wscript.exe', 'cscript.exe', 'cmd.exe')) { return $false }
    $entries = @(
        'apps\pc-agent\src\main.ts', 'apps\pc-agent\app\main.mjs',
        'apps\relay-server\src\main.ts', 'apps\relay-server\app\main.mjs',
        'scripts\installer-server.mjs', 'scripts\first-start-mac.mjs',
        'scripts\start-workspace-services.mjs', 'scripts\first-start-config.mjs',
        'scripts\release-web.mjs', 'scripts\start-release-web.mjs',
        'scripts\first-start.ps1', 'scripts\show-installer.ps1',
        'scripts\start-agent.ps1', 'scripts\start-mobile-chrome.ps1',
        'scripts\screen-shield.ps1', 'Screen-Shield-CodeR.vbs',
        'node_modules\@dcloudio\vite-plugin-uni\bin\uni.js',
        'apps\mobile\node_modules\@dcloudio\vite-plugin-uni\bin\uni.js',
        'Start-CodeR.vbs', 'Start-CodeR.cmd'
    )

    foreach ($entry in @('deepseek\main', 'grok\main', 'claude\main', 'claude\login', 'gemini\main', 'gemini\login', 'api\main')) {
        $entries += 'apps\pc-agent\src\' + $entry + '.ts'
        $entries += 'apps\pc-agent\app\' + $entry + '.mjs'
    }


    foreach ($entry in $entries) {
        $escaped = [regex]::Escape((Join-Path $workspace $entry)).Replace('\\', '[\\/]')

        if ($Process.CommandLine -match ('(?:^|["\s])' + $escaped + '(?:["\s]|$)')) { return $true }
    }

    return $false
}

# Recognize only tasks owned by the current Windows user and this installation.
# Task is one of CodeR's fixed root-level task names.
function Test-UninstallTask {
    param($Task)

    $taskSid = $Task.Principal.UserId

    if ($taskSid -ne $currentSid) {
        try { $taskSid = (New-Object Security.Principal.NTAccount($taskSid)).Translate([Security.Principal.SecurityIdentifier]).Value } catch { return $false }
    }

    if ($taskSid -ne $currentSid) { return $false }

    foreach ($action in $Task.Actions) {
        if ((Test-UninstallPath $action.WorkingDirectory $workspace) -or (Test-UninstallPath $action.Execute $workspace) -or (Test-UninstallCommand $action.Arguments $workspace)) { return $true }

        if ($Task.TaskName -eq ('CodeR Desktop Action ' + $currentSid) -and $action.WorkingDirectory -eq $configuration -and $action.Arguments.Contains('"' + (Join-Path $configuration 'desktop-action.vbs') + '"')) { return $true }
    }

    return $false
}

# Repeat the same fixed operation under UAC when protected boot tasks or services require it.
function Invoke-ElevatedUninstall {
    $elevatedResult = $Result + '.elevated'
    $arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "{0}" -Plan "{1}" -Result "{2}" -KeepConfig {3} -Elevated' -f $PSCommandPath, $Plan, $elevatedResult, $KeepConfig
    $worker = Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList $arguments -Verb RunAs -WindowStyle Hidden -WorkingDirectory ([IO.Path]::GetTempPath()) -PassThru
    $worker.WaitForExit()

    if (-not (Test-Path -LiteralPath $elevatedResult)) { throw '管理员操作未完成，未删除安装目录。' }
    $value = Get-Content -LiteralPath $elevatedResult -Raw -Encoding UTF8
    [IO.File]::WriteAllText($Result, $value, (New-Object Text.UTF8Encoding($false)))
}

try {
    $taskNames = @('CodeR Agent Boot', 'CodeR Clash Desktop', 'CodeR Clash Desktop Handoff', ('CodeR Desktop Action ' + $currentSid), ('CodeR Screen Shield ' + $currentSid))
    $tasks = @(Get-ScheduledTask -TaskPath '\' -ErrorAction Stop | Where-Object { $_.TaskName -in $taskNames -and (Test-UninstallTask $_) })

    if ($tasks.Count -gt 0 -and -not $isAdministrator -and -not $Elevated) {
        Invoke-ElevatedUninstall

        exit 0
    }

    foreach ($task in $tasks) {
        if ($task.State -eq 'Running') { Stop-ScheduledTask -InputObject $task -ErrorAction Stop }
        Unregister-ScheduledTask -InputObject $task -Confirm:$false -ErrorAction Stop
    }

    # Include detached Node services and their actual child processes, not all Node processes.
    $uninstallerDirectory = Split-Path -Parent $PSCommandPath
    $uninstallerRuntime = Join-Path $uninstallerDirectory 'node.exe'
    $known = @{}
    $protectedIdentities = @{}
    $serviceProcesses = New-Object 'Collections.Generic.HashSet[int]'
    $deadline = [DateTime]::UtcNow.AddSeconds(30)

    foreach ($service in (Get-CimInstance Win32_Service -ErrorAction Stop)) {
        if ($service.ProcessId -gt 0) { [void]$serviceProcesses.Add([int]$service.ProcessId) }
    }

    for ($attempt = 0; $attempt -lt 100; $attempt++) {
        $snapshot = @(Get-CimInstance Win32_Process -ErrorAction Stop)
        $owned = New-Object 'Collections.Generic.HashSet[int]'
        $protected = New-Object 'Collections.Generic.HashSet[int]'
        $processesById = @{}

        foreach ($item in $snapshot) { $processesById[[int]$item.ProcessId] = $item }

        # Rebuild ownership after every stop: an agent can respawn a child while it exits.
        # Retain exact identities for orphaned CLI children and the staged uninstaller.
        foreach ($item in $snapshot) {
            $previous = $protectedIdentities[[int]$item.ProcessId]
            $sameProtected = $previous -and $previous.CreationDate -eq $item.CreationDate -and $previous.CommandLine -eq $item.CommandLine

            if ($sameProtected -or ($item.ExecutablePath -eq $uninstallerRuntime -and (
                $item.CommandLine -match ('(?:^|["\s])' + [regex]::Escape((Join-Path $uninstallerDirectory 'uninstall-server.mjs')) + '(?:["\s]|$)') -or
                $item.CommandLine -match ('(?:^|["\s])' + [regex]::Escape((Join-Path $uninstallerDirectory 'uninstall-worker.mjs')) + '(?:["\s]|$)')
            ))) { [void]$protected.Add([int]$item.ProcessId) }
        }

        do {
            $changed = $false

            foreach ($item in $snapshot) {
                if ($protected.Contains([int]$item.ParentProcessId) -and $protected.Add([int]$item.ProcessId)) { $changed = $true }
            }
        } while ($changed)

        foreach ($item in $snapshot) {
            if ($protected.Contains([int]$item.ProcessId)) {
                $protectedIdentities[[int]$item.ProcessId] = $item

                continue
            }
            $previous = $known[[int]$item.ProcessId]
            $sameOwned = $previous -and $previous.CreationDate -eq $item.CreationDate -and $previous.CommandLine -eq $item.CommandLine

            if ($sameOwned -or (Test-WorkspaceProcess $item)) { [void]$owned.Add([int]$item.ProcessId) }
        }

        do {
            $changed = $false

            foreach ($item in $snapshot) {
                if ($protected.Contains([int]$item.ProcessId) -or -not $owned.Contains([int]$item.ParentProcessId)) { continue }
                $parent = $processesById[[int]$item.ParentProcessId]

                # ParentProcessId survives the original parent's exit and PID reuse.
                # System-managed services and unverifiable/older processes are not application descendants.
                if (-not $item.ExecutablePath -or -not $item.CreationDate -or -not $parent.CreationDate -or
                    $item.CreationDate -lt $parent.CreationDate -or $serviceProcesses.Contains([int]$item.ProcessId)) { continue }

                if ($owned.Add([int]$item.ProcessId)) { $changed = $true }
            }
        } while ($changed)

        if ($owned.Count -eq 0) { break }

        if ([DateTime]::UtcNow -ge $deadline -or $attempt -eq 99) {
            $remaining = @($snapshot | Where-Object { $owned.Contains([int]$_.ProcessId) } | ForEach-Object { $_.Name + ' (PID ' + $_.ProcessId + ')' })

            throw ('电脑代理或网页进程尚未退出，请关闭正在运行的 CodeR 后重试。' + ($remaining -join ', '))
        }

        foreach ($item in $snapshot) {
            if (-not $owned.Contains([int]$item.ProcessId) -or $item.ProcessId -eq $PID) { continue }
            $known[[int]$item.ProcessId] = $item
            $running = $null

            try {
                $running = Get-Process -Id $item.ProcessId -ErrorAction SilentlyContinue

                if (-not $running) { continue }
                [void]$running.Handle
                $current = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $item.ProcessId) -ErrorAction Stop

                if ($current -and $current.CreationDate -eq $item.CreationDate -and $current.CommandLine -eq $item.CommandLine) {
                    Stop-Process -InputObject $running -Force -ErrorAction Stop
                }
            } catch {
                $current = Get-CimInstance Win32_Process -Filter ('ProcessId = ' + $item.ProcessId) -ErrorAction Stop

                if ($current -and $current.CreationDate -eq $item.CreationDate -and $current.CommandLine -eq $item.CommandLine) { throw }
            } finally {
                if ($running) { $running.Dispose() }
            }
        }

        Start-Sleep -Milliseconds 100
    }

    $privateSnapshot = @(Get-CimInstance Win32_Process -ErrorAction Stop)
    $dataDirectories = @($configurationLocation)
    if ($settings.configurationAlias) { $dataDirectories += $configuration }

    foreach ($dataDirectory in $dataDirectories) {
        if ($KeepConfig -eq '0') {
            $shared = @($privateSnapshot | Where-Object { (Test-UninstallPath $_.ExecutablePath $dataDirectory) -or (Test-UninstallCommand $_.CommandLine $dataDirectory) })

            if ($shared.Count -gt 0) { throw '.coder 仍被其他进程使用，请关闭对应程序后重试。' }
        }

        foreach ($tool in @('clis', 'cli-versions')) {
            $toolRoot = Join-Path $dataDirectory ('tools\' + $tool)
            $toolUsers = @($privateSnapshot | Where-Object { (Test-UninstallPath $_.ExecutablePath $toolRoot) -or (Test-UninstallCommand $_.CommandLine $toolRoot) })
            if ($toolUsers.Count -gt 0) { throw 'CLI 程序仍被其他进程使用，请关闭对应程序后重试。' }
        }
    }

    $shell = New-Object -ComObject WScript.Shell

    $folders = @($settings.windows.desktop, $settings.windows.startup)

    if (-not $settings.windows) { $folders = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Startup')) }

    foreach ($folder in $folders) {
        foreach ($file in Get-ChildItem -LiteralPath $folder -Filter '*.lnk' -File -ErrorAction Stop) {
            try { $link = $shell.CreateShortcut($file.FullName) } catch { continue }

            if ((Test-UninstallPath $link.WorkingDirectory $workspace) -or (Test-UninstallPath $link.TargetPath $workspace) -or (Test-UninstallCommand $link.Arguments $workspace)) {
                Remove-Item -LiteralPath $file.FullName -Force -ErrorAction Stop
            }
        }
    }
    # Remove native installer registration only when it belongs to this exact installation.
    $nativeMetadata = Join-Path $workspace 'windows-installer.json'

    if (Test-Path -LiteralPath $nativeMetadata -PathType Leaf) {
        $native = Get-Content -LiteralPath $nativeMetadata -Raw -Encoding UTF8 | ConvertFrom-Json

        if ($native.appId -notmatch '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$' -or $native.locationKey -ne 'InstallLocation') {
            throw 'Invalid native installer registration metadata.'
        }
        $registryRoot = 'Registry::HKEY_USERS\' + $currentSid + '\Software\'
        $productKey = $registryRoot + $native.appId

        if (Test-Path -LiteralPath $productKey) {
            $registered = (Get-ItemProperty -LiteralPath $productKey -Name InstallLocation).InstallLocation

            if ([string]::Equals([IO.Path]::GetFullPath($registered).TrimEnd('\'), $workspace, [StringComparison]::OrdinalIgnoreCase)) {
                $uninstallKey = $registryRoot + 'Microsoft\Windows\CurrentVersion\Uninstall\' + $native.appId

                if (Test-Path -LiteralPath $uninstallKey) { Remove-Item -LiteralPath $uninstallKey -Recurse -Force }
                Remove-Item -LiteralPath $productKey -Recurse -Force
            }
        }
    }

    [IO.File]::WriteAllText($Result, '{"ok":true}', (New-Object Text.UTF8Encoding($false)))
} catch {
    if (-not $isAdministrator -and -not $Elevated -and $_.Exception -is [UnauthorizedAccessException]) {
        try { Invoke-ElevatedUninstall; exit 0 } catch { $failure = $_.Exception.Message }
    } else { $failure = $_.Exception.Message }
    $value = @{ ok = $false; error = $failure } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($Result, $value, (New-Object Text.UTF8Encoding($false)))
}
