param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('configuration', 'directoryPicker', 'codexLogin', 'claudeLogin', 'geminiLogin', 'desktopPet', 'desktopPetWorkbench', 'knowledgeResource', 'chatFileFolder', 'chatFileSelect')]
    [string]$Kind,
    [Parameter(Mandatory = $true)]
    [string]$ConfigDirectory
)

$ErrorActionPreference = 'Stop'
$ConfigDirectory = [IO.Path]::GetFullPath($ConfigDirectory)
trap {
    $failure = $_
    $diagnosticDirectory = Join-Path $ConfigDirectory 'logs'
    New-Item -ItemType Directory -Path $diagnosticDirectory -Force | Out-Null
    $reason = [regex]::Replace($_.Exception.Message, 'https?://[^\s]+', '[网址已省略]')
    Add-Content -LiteralPath (Join-Path $diagnosticDirectory 'desktop-action.log') -Value ([DateTime]::UtcNow.ToString('o') + ' ' + $reason) -Encoding UTF8
    throw $failure
}

$target = $ConfigDirectory

if ($Kind -eq 'codexLogin') {
    $address = [Uri]$env:CODER_DESKTOP_URL

    if ($address.Scheme -ne 'https' -or $address.Host -notin @('auth.openai.com', 'chatgpt.com') -or $address.UserInfo -or -not $address.IsDefaultPort) {
        throw '拒绝打开非官方登录地址。'
    }

    $target = $address.AbsoluteUri
} elseif ($Kind -eq 'chatFileSelect') {
    $resource = Get-Item -LiteralPath $env:CODER_DESKTOP_URL -Force -ErrorAction Stop
    if ($resource -isnot [IO.FileInfo]) { throw '文件位置无效。' }
    $target = $resource.FullName
} elseif ($Kind -in @('knowledgeResource', 'chatFileFolder')) {
    $resource = Get-Item -LiteralPath $env:CODER_DESKTOP_URL -ErrorAction Stop
    if ($resource.PSProvider.Name -ne 'FileSystem' -or ($Kind -eq 'chatFileFolder' -and -not $resource.PSIsContainer)) { throw '资料位置无效。' }
    $target = $resource.FullName
} elseif ($Kind -eq 'desktopPetWorkbench') {
    . (Join-Path $PSScriptRoot 'open-local-workbench.ps1')
    $target = Get-CodeRWorkbenchAddress $env:CODER_DESKTOP_URL
    $workspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
}

if ((Get-Process -Id $PID).SessionId -gt 0) {
    if ($Kind -eq 'directoryPicker') {
        . (Join-Path $PSScriptRoot 'select-directory.ps1')
        $selectedPath = Select-CodeRDirectory -ConfigDirectory $ConfigDirectory
        [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
        Write-Output (@{ path = $selectedPath } | ConvertTo-Json -Compress)
    } elseif ($Kind -eq 'chatFileSelect') {
        . (Join-Path $PSScriptRoot 'select-desktop-file.ps1')
        Select-CodeRDesktopFile -Path $target
    } elseif ($Kind -eq 'desktopPetWorkbench') {
        Open-CodeRWorkbench -Url $target -Workspace $workspace -ConfigDirectory $ConfigDirectory
    } elseif ($Kind -eq 'desktopPet') {
        $entry = Join-Path $PSScriptRoot 'desktop-pet\windows.ps1'
        Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList ('-NoProfile -STA -ExecutionPolicy Bypass -File "' + $entry + '" -ConfigDirectory "' + $ConfigDirectory + '"') -WindowStyle Hidden -ErrorAction Stop
    } elseif ($Kind -in @('claudeLogin', 'geminiLogin')) {
        $loginScript = Join-Path $ConfigDirectory ('login-' + $Kind.Substring(0, $Kind.Length - 5).ToLowerInvariant() + '.ps1')
        if (-not (Test-Path -LiteralPath $loginScript -PathType Leaf) -or ((Get-Item -LiteralPath $loginScript).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '登录脚本不存在或路径无效，请重新点击登录。' }
        Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "' + $loginScript + '"') -WindowStyle Normal -ErrorAction Stop
    } else {
        Start-Process -FilePath $target -ErrorAction Stop
    }

    return
}

$userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$taskName = 'CodeR Desktop Action ' + $userSid
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction Stop
$launcherPath = Join-Path $ConfigDirectory 'desktop-action.vbs'
$launcherArguments = '//B //NoLogo "' + $launcherPath + '"'
$expectedExecutable = Join-Path $env:SystemRoot 'System32\wscript.exe'
$taskUserSid = $task.Principal.UserId

if ($taskUserSid -notlike 'S-1-*') {
    $taskAccount = New-Object Security.Principal.NTAccount($taskUserSid)
    $taskUserSid = $taskAccount.Translate([Security.Principal.SecurityIdentifier]).Value
}

if ($taskUserSid -ne $userSid -or $task.Principal.RunLevel -ne 'Limited' -or $task.Principal.LogonType -ne 'Interactive' -or @($task.Actions).Count -ne 1 -or
    $task.Actions.Execute -ne $expectedExecutable) {
    throw '桌面操作任务与当前用户配置不一致，请重新安装电脑启动任务。'
}

$moveTask = $task.Actions.Arguments -ne $launcherArguments
if ($moveTask) {
    $knownOldAction = $false
    if ($env:CODER_DESKTOP_ACTION_PREVIOUS) {
        foreach ($previous in (ConvertFrom-Json -InputObject $env:CODER_DESKTOP_ACTION_PREVIOUS)) {
            $previousLauncher = Join-Path $previous 'desktop-action.vbs'
            if ($task.Actions.Arguments -eq ('//B //NoLogo "' + $previousLauncher + '"')) {
                $knownOldAction = $true
                break
            }
        }
    }
    if (-not $knownOldAction) {
        throw '桌面操作任务与当前用户配置不一致，请重新安装电脑启动任务。'
    }
}

$configItem = Get-Item -LiteralPath $ConfigDirectory -ErrorAction SilentlyContinue
if (-not $configItem) {
    New-Item -ItemType Directory -Path $ConfigDirectory -Force | Out-Null
} elseif ($configItem.Attributes -band [IO.FileAttributes]::ReparsePoint) {
    $origin = Get-Content -LiteralPath (Join-Path $ConfigDirectory '.coder-migration-origin.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $destination = @($configItem.Target)[0]
    if (-not $destination -or $origin.source -ne $ConfigDirectory -or $origin.target -ne [IO.Path]::GetFullPath($destination)) {
        throw 'CodeR 数据目录联接未经验证。'
    }
}

$requestPath = Join-Path $ConfigDirectory 'desktop-request.json'
$resultPath = Join-Path $ConfigDirectory 'desktop-result.json'
$lockPath = Join-Path $ConfigDirectory 'desktop-request.lock'
$lock = [IO.File]::Open($lockPath, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)

try {
    # Refresh the fixed helper after program updates; Name identifies a trusted bundled script.
    $helpers = @('desktop-action.ps1', 'desktop-action.vbs', 'select-directory.ps1')
    if ($Kind -eq 'chatFileSelect') { $helpers += 'select-desktop-file.ps1' }
    if ($Kind -eq 'desktopPetWorkbench') { $helpers += 'open-local-workbench.ps1' }
    foreach ($name in $helpers) {
        $source = Join-Path $PSScriptRoot $name
        $destination = Join-Path $ConfigDirectory $name

        if ((Test-Path -LiteralPath $destination) -and ((Get-Item -LiteralPath $destination).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw '桌面辅助脚本路径无效，请检查电脑配置目录。'
        }

        if (-not (Test-Path -LiteralPath $destination -PathType Leaf) -or
            (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash) {
            Copy-Item -LiteralPath $source -Destination $destination -Force
        }
    }

    if ($Kind -eq 'desktopPet') {
        $petDirectory = Join-Path $ConfigDirectory 'desktop-pet'
        New-Item -Path $petDirectory -ItemType Directory -Force | Out-Null
        foreach ($name in @(
            'windows.ps1', 'window.xaml', 'sprite.ps1', 'motion.ps1', 'effects.ps1', 'face.ps1', 'accessories.ps1', 'menu.ps1', 'menu.xaml',
            'motions.json', 'faces.json', 'fire.json', 'lights.json', 'accessories.json', 'menu.json',
            'xiaoma.png', 'xiaoma-body.png', 'xiaoma-left-arm.png', 'xiaoma-right-arm.png'
        )) {
            $source = Join-Path $PSScriptRoot ('desktop-pet\' + $name)
            $destination = Join-Path $petDirectory $name
            if (((Get-Item -LiteralPath $petDirectory).Attributes -band [IO.FileAttributes]::ReparsePoint) -or
                ((Test-Path -LiteralPath $destination) -and ((Get-Item -LiteralPath $destination).Attributes -band [IO.FileAttributes]::ReparsePoint))) {
                throw '桌面宠物资源路径无效。'
            }
            if (-not (Test-Path -LiteralPath $destination -PathType Leaf) -or
                (Get-FileHash -LiteralPath $source).Hash -ne (Get-FileHash -LiteralPath $destination).Hash) {
                Copy-Item -LiteralPath $source -Destination $destination -Force
            }
        }
    }

    $requestId = [Guid]::NewGuid().ToString('N')
    $request = @{ id = $requestId; kind = $Kind; createdAt = [DateTime]::UtcNow.ToString('o'); url = $env:CODER_DESKTOP_URL; configDirectory = $ConfigDirectory }
    if ($Kind -eq 'desktopPetWorkbench') { $request.workspace = $workspace }
    $taskUpdates = @{}
    if ($moveTask) {
        $taskUpdates.Action = New-ScheduledTaskAction -Execute $expectedExecutable -Argument $launcherArguments -WorkingDirectory $ConfigDirectory
    }
    if ($Kind -eq 'directoryPicker' -and $task.Settings.ExecutionTimeLimit -ne 'PT6M') {
        $task.Settings.ExecutionTimeLimit = 'PT6M'
        $taskUpdates.Settings = $task.Settings
    }
    if ($taskUpdates.Count) {
        Set-ScheduledTask -TaskName $taskName @taskUpdates -ErrorAction Stop | Out-Null
    }

    [IO.File]::WriteAllText($requestPath, ($request | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))
    Start-ScheduledTask -TaskName $taskName -ErrorAction Stop
    $deadline = [DateTime]::UtcNow.AddSeconds($(if ($Kind -eq 'directoryPicker') { 305 } else { 10 }))

    while ([DateTime]::UtcNow -lt $deadline) {
        if (Test-Path -LiteralPath $resultPath -PathType Leaf) {
            $result = Get-Content -LiteralPath $resultPath -Raw -Encoding UTF8 | ConvertFrom-Json

            if ($result.id -eq $requestId) {
                if (-not $result.opened) { throw $result.message }

                if ($Kind -eq 'directoryPicker') {
                    [Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
                    Write-Output (@{ path = $result.path } | ConvertTo-Json -Compress)
                }

                return
            }
        }

        Start-Sleep -Milliseconds 200
    }

    throw '电脑桌面操作未完成，请先登录 Windows 后重试。'
} finally {
    try {
        if (Test-Path -LiteralPath $requestPath -PathType Leaf) {
            Remove-Item -LiteralPath $requestPath
        }
    } finally {
        $lock.Dispose()
    }
}
