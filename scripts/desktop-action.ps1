$ErrorActionPreference = 'Stop'
$requestPath = Join-Path $PSScriptRoot 'desktop-request.json'
$resultPath = Join-Path $PSScriptRoot 'desktop-result.json'
$request = $null

try {
    $request = Get-Content -LiteralPath $requestPath -Raw -Encoding UTF8 | ConvertFrom-Json

    $requestAge = [DateTime]::UtcNow.Subtract([DateTime]::Parse($request.createdAt).ToUniversalTime()).TotalSeconds

    if ($request.id -notmatch '^[a-f0-9]{32}$' -or $requestAge -gt 30 -or $requestAge -lt -5) {
        throw '桌面操作请求已过期，请重新点击。'
    }

    $configDirectory = $PSScriptRoot
    if ($request.configDirectory) {
        $configDirectory = [IO.Path]::GetFullPath($request.configDirectory)
    }

    if ($request.kind -eq 'directoryPicker') {
        . (Join-Path $PSScriptRoot 'select-directory.ps1')
        $selectedPath = Select-CodeRDirectory -ConfigDirectory $configDirectory
    } elseif ($request.kind -eq 'configuration') {
        $target = $configDirectory
    } elseif ($request.kind -eq 'chatFileSelect') {
        $resource = Get-Item -LiteralPath $request.url -Force -ErrorAction Stop
        if ($resource -isnot [IO.FileInfo]) { throw '文件位置无效。' }
        $target = $resource.FullName
    } elseif ($request.kind -in @('knowledgeResource', 'chatFileFolder')) {
        $resource = Get-Item -LiteralPath $request.url -ErrorAction Stop
        if ($resource.PSProvider.Name -ne 'FileSystem' -or ($request.kind -eq 'chatFileFolder' -and -not $resource.PSIsContainer)) { throw '资料位置无效。' }
        $target = $resource.FullName
    } elseif ($request.kind -eq 'codexLogin') {
        $address = [Uri]$request.url

        if ($address.Scheme -ne 'https' -or $address.Host -notin @('auth.openai.com', 'chatgpt.com') -or $address.UserInfo -or -not $address.IsDefaultPort) {
            throw '拒绝打开非官方登录地址。'
        }

        $target = $address.AbsoluteUri
    } elseif ($request.kind -eq 'desktopPetWorkbench') {
        . (Join-Path $PSScriptRoot 'open-local-workbench.ps1')
        $target = Get-CodeRWorkbenchAddress $request.url
    } elseif ($request.kind -eq 'desktopPet') {
        $target = Join-Path $configDirectory 'desktop-pet\windows.ps1'
        if (-not (Test-Path -LiteralPath $target -PathType Leaf) -or ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '缺少桌面宠物启动模块。' }
    } elseif ($request.kind -in @('claudeLogin', 'geminiLogin')) {
        $target = Join-Path $configDirectory ('login-' + $request.kind.Substring(0, $request.kind.Length - 5).ToLowerInvariant() + '.ps1')
        if (-not (Test-Path -LiteralPath $target -PathType Leaf) -or ((Get-Item -LiteralPath $target).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '登录脚本不存在或路径无效。' }
    } else {
        throw '不支持的桌面操作。'
    }

    if ($request.kind -eq 'directoryPicker') {
        $result = @{ id = $request.id; opened = $true; path = $selectedPath }
    } elseif ($request.kind -eq 'chatFileSelect') {
        . (Join-Path $PSScriptRoot 'select-desktop-file.ps1')
        Select-CodeRDesktopFile -Path $target
    } elseif ($request.kind -eq 'desktopPetWorkbench') {
        Open-CodeRWorkbench -Url $target -Workspace $request.workspace -ConfigDirectory $configDirectory
    } elseif ($request.kind -eq 'desktopPet') {
        Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList ('-NoProfile -STA -ExecutionPolicy Bypass -File "' + $target + '" -ConfigDirectory "' + $configDirectory + '"') -WindowStyle Hidden -ErrorAction Stop
    } elseif ($request.kind -in @('claudeLogin', 'geminiLogin')) {
        Start-Process -FilePath (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File "' + $target + '"') -WindowStyle Normal -ErrorAction Stop
    } else {
        Start-Process -FilePath $target -ErrorAction Stop
    }
    if ($request.kind -ne 'directoryPicker') {
        $result = @{ id = $request.id; opened = $true }
    }
} catch {
    $result = @{ id = $request.id; opened = $false; message = '无法打开电脑桌面窗口，请确认已登录 Windows 并重新点击。' }
}

$nextResultPath = $resultPath + '.next'
[IO.File]::WriteAllText($nextResultPath, ($result | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))
Move-Item -LiteralPath $nextResultPath -Destination $resultPath -Force
