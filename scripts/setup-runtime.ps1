# Resolve the migration pointer before Node is available.
# Anchor is the stable configuration entry; migrated data must match its ownership marker.
function Resolve-SetupDataDirectory {
    param([string]$Anchor)

    $Anchor = [IO.Path]::GetFullPath($Anchor)
    try {
        $pointer = Get-Item -LiteralPath ($Anchor + '.location.json') -Force -ErrorAction Stop
    } catch [Management.Automation.ItemNotFoundException] {
        return $Anchor
    }
    if ($pointer.PSIsContainer -or ($pointer.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'CodeR 数据目录指向无效。'
    }

    $location = Get-Content -LiteralPath $pointer.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($location.id -notmatch '^[a-f0-9-]{36}$' -or $location.target -notmatch '^(?:[a-z]:[\\/]|\\\\)' -or
        [IO.Path]::GetFileName($location.target) -ne '.coder') {
        throw 'CodeR 数据目录指向无效。'
    }
    $target = [IO.Path]::GetFullPath($location.target)
    $data = Get-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue
    if (-not $data) {
        throw ('CodeR 数据盘未连接或盘符已改变，请接回原磁盘并恢复原盘符：' + $target)
    }

    $marker = Get-Item -LiteralPath (Join-Path $target '.coder-migration-origin.json') -Force -ErrorAction SilentlyContinue
    if (-not $data.PSIsContainer -or ($data.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        -not $marker -or $marker.PSIsContainer -or ($marker.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'CodeR 无法验证已迁移的数据目录。'
    }

    $origin = Get-Content -LiteralPath $marker.FullName -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($origin.target -cne $target -or $origin.source -ne $Anchor -or $origin.id -cne $location.id) {
        throw 'CodeR 无法验证已迁移的数据目录。'
    }

    return $target
}

# Run a fixed program with separately supplied arguments and preserve its failure.
# Program is a verified executable; Arguments contains no shell command text.
function Invoke-SetupProgram {
    param([string]$Program, [string[]]$Arguments)

    & $Program @Arguments | Out-Host

    if ($LASTEXITCODE -ne 0) {
        throw ('命令执行失败：' + [IO.Path]::GetFileName($Program) + '，请检查上方提示后重试。')
    }
}

# Restore bundled modules in a staging directory and keep the previous tree on failure.
# Workspace is the installation root; Node is the bundled executable; Fingerprint describes the installed modules.
function Restore-SetupDependencies {
    param([string]$Workspace, [string]$Node, [string]$Fingerprint, [string]$ArchiveHash)

    $archive = Join-Path $Workspace 'runtime\windows-dependencies.zip'
    if (-not (Test-Path -LiteralPath $archive -PathType Leaf) -or
        (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $ArchiveHash) {
        throw '包内运行依赖缺失或校验失败，请重新下载安装包。'
    }

    $stage = Join-Path $Workspace ('.coder-dependencies-' + [Guid]::NewGuid().ToString('N'))
    $prepared = Join-Path $stage 'prepared'
    $backup = Join-Path $stage 'previous'
    $target = Join-Path $Workspace 'node_modules'
    $keepBackup = $false
    try {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        [IO.Compression.ZipFile]::ExtractToDirectory($archive, $prepared)

        if (-not (Test-Path -LiteralPath (Join-Path $prepared 'tsx\dist\loader.mjs') -PathType Leaf)) {
            throw '包内运行依赖不完整，请重新下载安装包。'
        }
        $protocol = Join-Path $Workspace 'packages\protocol'
        if (-not (Test-Path -LiteralPath (Join-Path $protocol 'package.json') -PathType Leaf)) {
            throw '安装包缺少共享协议文件，请重新下载安装包。'
        }
        & $Node -e "const fs = require('node:fs');const path = require('node:path');const link = process.argv[2];fs.mkdirSync(path.dirname(link), { recursive: true });fs.symlinkSync(process.argv[1], link, 'junction')" $protocol (Join-Path $prepared '@coder\protocol')
        if ($LASTEXITCODE -ne 0) { throw '无法建立共享协议链接，请检查安装目录。' }
        [IO.File]::WriteAllText((Join-Path $prepared '.coder-dependencies.sha256'), $Fingerprint)

        if (Test-Path -LiteralPath $target) {
            [IO.Directory]::Move($target, $backup)
            $keepBackup = $true
        }

        try {
            [IO.Directory]::Move($prepared, $target)
            $keepBackup = $false
        } catch {
            if ($keepBackup) {
                [IO.Directory]::Move($backup, $target)
                $keepBackup = $false
            }
            throw
        }
    } finally {
        if (-not $keepBackup -and (Test-Path -LiteralPath $stage -PathType Container)) {
            # Node removes npm junctions without following them into application files.
            & $Node -e "require('node:fs').rmSync(process.argv[1], { recursive: true, force: true, maxRetries: 3 })" $stage
            if ($LASTEXITCODE -ne 0) {
                Write-Warning '已准备依赖，临时目录清理失败。'
            }
        }
    }
}

# Accept an installed Node 24+ runtime; CLI package managers need a supported LTS.
# Path is an absolute Node executable path.
function Get-SetupDownload {
    param([string]$Uri, [string]$Destination)

    $curl = Get-Command curl.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1

    if ($curl) {
        & $curl.Source --fail --location --silent --show-error --connect-timeout 15 --max-time 600 --retry 2 --output $Destination $Uri

        if ($LASTEXITCODE -ne 0) { throw '运行环境下载失败，请检查网络后重试。' }
    } else {
        Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $Destination -TimeoutSec 600
    }
}

# Validate the selected Node executable; Path is an absolute local program path.
function Test-SetupNode {
    param([string]$Path)

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    $version = & $Path --version 2>$null

    return $LASTEXITCODE -eq 0 -and "$version" -match '^v(\d+)\.' -and [int]$Matches[1] -ge 24
}

# Reuse an existing runtime, otherwise download a portable LTS from Node's official host.
# Directory is the user's private configuration root; Workspace contains an optional bundled runtime.
function Resolve-SetupNode {
    param([string]$Directory, [string]$Workspace, [switch]$BundledOnly, [switch]$ExistingOnly)

    if ($Workspace) {
        $bundled = Join-Path $Workspace 'runtime\node\node.exe'

        if (Test-SetupNode $bundled) { return $bundled }
    }
    if ($BundledOnly) { throw '安装包缺少可用的 Node.js，请重新下载安装包。' }

    $installed = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1

    if ($installed -and (Test-SetupNode $installed.Source)) { return $installed.Source }
    $runtimeRoot = Join-Path $Directory 'tools\node'

    foreach ($runtime in @(Get-ChildItem -LiteralPath $runtimeRoot -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending)) {
        $candidate = Join-Path $runtime.FullName 'node.exe'

        if (Test-SetupNode $candidate) { return $candidate }
    }

    if ($ExistingOnly) { throw '找不到当前安装的 Node.js 运行环境。' }

    Write-Host '正在准备 Node.js 运行环境，无需管理员权限…' -ForegroundColor Cyan
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $architecture = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }
    $releases = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 60
    $release = $releases | Where-Object { $_.lts -and $_.version -match '^v24\.\d+\.\d+$' -and $_.files -contains ('win-' + $architecture + '-zip') } | Select-Object -First 1

    if (-not $release) { throw '未找到受支持的 Node.js LTS，请检查网络后重试。' }
    $name = 'node-' + $release.version + '-win-' + $architecture
    $zipName = $name + '.zip'
    $downloadRoot = Join-Path $Directory ('tools\download-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $downloadRoot -Force | Out-Null

    try {
        $checksums = (Invoke-WebRequest -UseBasicParsing -Uri ('https://nodejs.org/dist/' + $release.version + '/SHASUMS256.txt') -TimeoutSec 60).Content
        $line = ($checksums -split "`n") | Where-Object { $_ -match ('^[a-fA-F0-9]{64}\s+' + [regex]::Escape($zipName) + '\s*$') } | Select-Object -First 1

        if (-not $line) { throw 'Node.js 校验信息不完整，未执行下载程序。' }
        $archive = Join-Path $downloadRoot $zipName
        Get-SetupDownload ('https://nodejs.org/dist/' + $release.version + '/' + $zipName) $archive
        $expected = ($line.Trim() -split '\s+')[0]

        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expected) { throw 'Node.js 下载校验失败，请重新运行启动入口。' }
        New-Item -ItemType Directory -Path $runtimeRoot -Force | Out-Null
        Expand-Archive -LiteralPath $archive -DestinationPath $runtimeRoot -Force
        $candidate = Join-Path $runtimeRoot ($name + '\node.exe')

        if (-not (Test-SetupNode $candidate)) { throw 'Node.js 运行环境校验失败。' }

        return $candidate
    } finally {
        $checkedDownload = [IO.Path]::GetFullPath($downloadRoot)
        $expectedParent = [IO.Path]::GetFullPath((Join-Path $Directory 'tools')).TrimEnd('\') + '\'

        if (-not $checkedDownload.StartsWith($expectedParent, [StringComparison]::OrdinalIgnoreCase) -or (Split-Path -Leaf $checkedDownload) -notlike 'download-*') { throw '拒绝清理安装目录之外的文件。' }
        Remove-Item -LiteralPath $checkedDownload -Recurse -Force
    }
}
