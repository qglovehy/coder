# Validate the same workbench URL in foreground and scheduled desktop requests.
function Get-CodeRWorkbenchAddress {
    param([string]$Url)

    $address = [Uri]$Url
    if ($address.Scheme -ne 'http' -or $address.Host -ne '127.0.0.1' -or
        $address.Port -lt 9006 -or $address.UserInfo -or $address.AbsolutePath -ne '/' -or
        $address.Query -or $address.Fragment -notmatch '^#/pages/workspace/index\?localSetup=[^&]+(?:&desktopPet=(pending|settings|knowledge))?$') {
        throw '只能打开本机 CodeR 工作台。'
    }

    return $address.AbsoluteUri
}

# Open the validated URL from the interactive desktop using the installation's launcher.
function Open-CodeRWorkbench {
    param([string]$Url, [string]$Workspace, [string]$ConfigDirectory)

    if (-not [IO.Path]::IsPathRooted($Workspace)) { throw 'CodeR 安装目录无效。' }
    $Workspace = [IO.Path]::GetFullPath($Workspace)
    if (Test-Path -LiteralPath (Join-Path $Workspace '.coder-install.lock')) {
        throw 'CodeR 正在安装，请稍后重试。'
    }
    $entry = Join-Path $Workspace 'scripts\desktop-mode.mjs'
    . (Join-Path $Workspace 'scripts\setup-runtime.ps1')
    $node = Resolve-SetupNode -Directory $ConfigDirectory -Workspace $Workspace -ExistingOnly
    $previousUrl = $env:CODER_DESKTOP_URL
    $previousDirectory = $env:CODER_CONFIG_DIR

    try {
        $env:CODER_DESKTOP_URL = $Url
        $env:CODER_CONFIG_DIR = $ConfigDirectory
        & $node $entry --open-workbench
        if ($LASTEXITCODE -ne 0) { throw '无法打开本机 CodeR 工作台。' }
    } finally {
        $env:CODER_DESKTOP_URL = $previousUrl
        $env:CODER_CONFIG_DIR = $previousDirectory
    }
}
