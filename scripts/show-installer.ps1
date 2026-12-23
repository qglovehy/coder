param([switch]$AutoStart)

$ErrorActionPreference = 'Stop'
$setupWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$setupAnchor = $env:CODER_CONFIG_DIR

if (-not $setupAnchor) { $setupAnchor = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.coder' }
$setupDirectory = $null

# Check required delivery files before downloading or executing any installer programs.
# Workspace is the extracted project directory; the manifest contains only project-relative files.
function Assert-InstallerFiles {
    param([string]$Workspace)

    $manifestPath = Join-Path $Workspace 'scripts\delivery-files.json'

    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
        throw ('安装目录不完整，缺少文件：' + $manifestPath + "`n请完整解压安装包，保留 scripts 目录后重新启动。")
    }
    $required = Get-Content -LiteralPath $manifestPath -Encoding UTF8 -Raw | ConvertFrom-Json
    $missing = @($required | Where-Object { -not (Test-Path -LiteralPath (Join-Path $Workspace $_) -PathType Leaf) })

    if ($missing.Count -gt 0) {
        throw ("安装目录不完整，缺少文件：`n" + ($missing -join "`n") + "`n请完整解压安装包后重新启动。")
    }
}

try {
    . (Join-Path $PSScriptRoot 'setup-runtime.ps1')
    $setupDirectory = Resolve-SetupDataDirectory $setupAnchor
    Assert-InstallerFiles $setupWorkspace
    $dataItem = Get-Item -LiteralPath $setupDirectory -Force -ErrorAction SilentlyContinue
    if ($AutoStart -and -not $dataItem) {
        throw ("找不到 CodeR 数据目录 .coder。`n预期位置：$setupDirectory`n请确认数据目录还在原位置。如果是首次使用，请从安装目录运行 Start-CodeR.vbs 完成初始化。")
    }
    if ($dataItem -and ($dataItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        $dataTarget = @($dataItem.Target)[0]
        if (-not $dataTarget -or -not (Test-Path -LiteralPath $dataTarget -PathType Container)) {
            throw ("找不到 CodeR 数据目录 .coder。`n目标位置：$dataTarget`n若已迁移到移动固态，请接回硬盘并恢复原盘符，然后重新启动 CodeR。")
        }
    }
    $setupNode = Resolve-SetupNode $setupDirectory -Workspace $setupWorkspace
    $arguments = '"' + (Join-Path $PSScriptRoot 'installer-server.mjs') + '"'

    if ($AutoStart) { $arguments += ' --open' }
    New-Item -ItemType Directory -Path (Join-Path $setupDirectory 'logs') -Force | Out-Null
    Start-Process -FilePath $setupNode -ArgumentList $arguments -WorkingDirectory $setupWorkspace -WindowStyle Hidden -RedirectStandardOutput (Join-Path $setupDirectory 'logs\installer.out.log') -RedirectStandardError (Join-Path $setupDirectory 'logs\installer.err.log') | Out-Null
} catch {
    $launchError = $_.Exception.Message

    try {
        if ($setupDirectory) {
            New-Item -ItemType Directory -Path (Join-Path $setupDirectory 'logs') -Force | Out-Null
            Add-Content -LiteralPath (Join-Path $setupDirectory 'logs\launcher-error.log') -Value ([DateTime]::UtcNow.ToString('o') + ' ' + $launchError) -Encoding UTF8
        }
    } catch {
        # The original launch error must remain visible even if the log directory is not writable.
    }
    Add-Type -AssemblyName System.Windows.Forms
    [void][Windows.Forms.MessageBox]::Show($launchError, 'CodeR 启动失败', 'OK', 'Error')

    # Exit 2 tells the VBS entry that the concrete error has already been displayed.
    exit 2
}
