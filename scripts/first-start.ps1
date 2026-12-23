param(
    [switch]$SetupOnly,
    [switch]$NoBrowser,
    [string]$ProgressFile
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
$OutputEncoding = [Console]::OutputEncoding
$offlineInstaller = $env:CODER_WINDOWS_OFFLINE_INSTALL -eq '1'
if ($offlineInstaller) { Remove-Item Env:\CODER_WINDOWS_OFFLINE_INSTALL }
$setupWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$setupDirectory = $env:CODER_CONFIG_DIR

if (-not $setupDirectory) {
    $setupDirectory = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.coder'
}

$setupDirectory = [IO.Path]::GetFullPath($setupDirectory)
$setupAnchor = $setupDirectory

if ($setupDirectory -eq $setupWorkspace -or $setupDirectory.StartsWith($setupWorkspace.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'CODER_CONFIG_DIR 必须放在项目目录之外。'
}

. (Join-Path $PSScriptRoot 'setup-runtime.ps1')

# Publish installer progress atomically; never include account credentials or connection tokens.
# Step is the current phase; Detail describes it; Status is running/completed/failed; NodePath is the resolved runtime.
function Write-SetupProgress {
    param([int]$Step, [string]$Detail, [string]$Status = 'running', [string]$NodePath = '')

    $script:setupStep = $Step

    if (-not $ProgressFile) { return }
    $state = @{ step = $Step; detail = $Detail; status = $Status; nodePath = $NodePath; directory = $setupDirectory }
    $temporary = $ProgressFile + '.next'

    try {
        [IO.File]::WriteAllText($temporary, ($state | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))

        for ($attempt = 0; $attempt -lt 100; $attempt++) {
            try {
                if (Test-Path -LiteralPath $ProgressFile) {
                    [IO.File]::Replace($temporary, $ProgressFile, [Management.Automation.Language.NullString]::Value)
                } else {
                    [IO.File]::Move($temporary, $ProgressFile)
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

# Read structured setup data; CLI path resolution is loaded only after dependencies exist.
# Action selects a fixed operation; WithLoader enables the project's TypeScript loader.
function Read-SetupConfiguration {
    param([string]$Action, [switch]$WithLoader, [string[]]$ExtraArguments = @())

    $arguments = @()

    if ($WithLoader) { $arguments += @('--import', ([Uri](Join-Path $setupWorkspace 'node_modules\tsx\dist\loader.mjs')).AbsoluteUri) }
    $arguments += @((Join-Path $PSScriptRoot 'first-start-config.mjs'), $Action)
    $arguments += $ExtraArguments
    $result = & $setupNode @arguments

    if ($LASTEXITCODE -ne 0) { throw '首次启动配置失败，请检查上方提示。' }

    return $result | ConvertFrom-Json
}

$setupLock = New-Object Threading.Mutex($false, 'Local\CodeRFirstStart')
$setupLocked = $false
$script:setupStep = -1

try {
    if (Test-Path -LiteralPath (Join-Path $setupWorkspace '.coder-install.lock')) {
        throw '程序安装尚未完成，请重新运行安装器完成安装后再启动。'
    }

    try { $setupLocked = $setupLock.WaitOne(0) } catch [Threading.AbandonedMutexException] { $setupLocked = $true }

    if (-not $setupLocked) { throw '已有启动窗口正在准备环境，请等待完成。' }
    $setupDirectory = Resolve-SetupDataDirectory $setupAnchor
    Write-SetupProgress 0 '准备包内 Node.js 运行环境'
    $setupNode = Resolve-SetupNode $setupDirectory -Workspace $setupWorkspace -BundledOnly:$offlineInstaller
    $env:PATH = (Split-Path -Parent $setupNode) + ';' + $env:PATH
    $configuration = Read-SetupConfiguration initialize
    $setupDirectory = $configuration.directory

    foreach ($item in $configuration.environment.PSObject.Properties) {
        [Environment]::SetEnvironmentVariable($item.Name, [string]$item.Value, 'Process')
    }
    Write-SetupProgress 2 '安装项目依赖，首次可能需要几分钟'
    $npm = Join-Path (Split-Path -Parent $setupNode) 'node_modules\npm\bin\npm-cli.js'

    if (-not (Test-Path -LiteralPath $npm -PathType Leaf)) { throw '当前 Node.js 缺少 npm，请安装完整 Node.js 后重试。' }
    $stamp = Join-Path $setupWorkspace 'node_modules\.coder-dependencies.sha256'
    $runtimeIdentity = & $setupNode -p "process.platform + '/' + process.arch + '/' + process.versions.node"
    $lockHash = (Get-FileHash -LiteralPath (Join-Path $setupWorkspace 'package-lock.json') -Algorithm SHA256).Hash
    $fingerprint = $lockHash + ':' + $runtimeIdentity + ':' + $setupWorkspace.ToLowerInvariant()
    $bootstrapPath = Join-Path $setupWorkspace 'runtime\windows-bootstrap.json'
    $bootstrap = if (Test-Path -LiteralPath $bootstrapPath -PathType Leaf) {
        Get-Content -LiteralPath $bootstrapPath -Raw -Encoding UTF8 | ConvertFrom-Json
    }
    $useBundledDependencies = $bootstrap -and $bootstrap.lockSha256 -eq $lockHash -and $bootstrap.runtime -eq $runtimeIdentity
    if ($offlineInstaller -and -not $useBundledDependencies) {
        throw '包内运行依赖与当前版本不匹配，请重新下载安装包。'
    }
    $legacyIdentity = $runtimeIdentity -replace '^win32/[^/]+/', 'win32/ + process.arch + /'
    $legacyFingerprint = $lockHash + ':' + $legacyIdentity + ':' + $setupWorkspace.ToLowerInvariant()
    $dependenciesReady = (Test-Path -LiteralPath $stamp -PathType Leaf) -and (Get-Content -LiteralPath $stamp -Raw).Trim() -in @($fingerprint, $legacyFingerprint)

    if (-not (Test-Path -LiteralPath (Join-Path $setupWorkspace 'node_modules\tsx\dist\loader.mjs') -PathType Leaf)) { $dependenciesReady = $false }

    if (-not $dependenciesReady -and $useBundledDependencies) {
        Write-SetupProgress 2 '解包安装包内的项目依赖'
        Restore-SetupDependencies $setupWorkspace $setupNode $fingerprint $bootstrap.archiveSha256
    } elseif (-not $dependenciesReady) {
        $restored = $false
        if (Test-Path -LiteralPath (Join-Path $setupWorkspace 'runtime\node\dependencies.sha256') -PathType Leaf) {
            Write-SetupProgress 2 '解包安装包内的项目依赖'
            $restored = Read-SetupConfiguration restore-bundled-dependencies
        }
        if (-not $restored) {
            Write-SetupProgress 2 '下载并安装项目依赖'
            Write-Host '首次准备项目依赖，可能需要几分钟…' -ForegroundColor Cyan
            $dependencyMode = if (Test-Path -LiteralPath (Join-Path $setupWorkspace 'release.json') -PathType Leaf) { '--omit=dev' } else { '--include=dev' }
            Invoke-SetupProgram $setupNode @($npm, 'ci', '--prefix', $setupWorkspace, $dependencyMode, '--no-audit', '--no-fund')
        }
        [IO.File]::WriteAllText($stamp, $fingerprint)
    }

    Write-SetupProgress 2 '验证项目依赖'
    $state = Read-SetupConfiguration inspect -WithLoader

    $cliManifest = Join-Path $setupWorkspace 'runtime\codex.json'
    $cliProgress = if ($offlineInstaller -or $bootstrap -or (Test-Path -LiteralPath $cliManifest -PathType Leaf)) {
        '正在校验包内 Codex CLI…'
    } else {
        '正在准备 Codex CLI…'
    }
    Write-SetupProgress 3 $cliProgress
    $codexAction = if ($offlineInstaller) { 'prepare-bundled-codex' } else { 'prepare-codex' }
    [void](Read-SetupConfiguration $codexAction -WithLoader)
    Write-Host ('电脑配置位置：' + $setupDirectory)

    if ($SetupOnly) {
        Write-SetupProgress 6 '运行环境已准备完成' -Status completed -NodePath $setupNode

        return
    }
    Write-SetupProgress 4 '启动电脑代理和网页服务'
    try {
        & (Join-Path $PSScriptRoot 'install-desktop-action.ps1') -ConfigDirectory $setupAnchor | Out-Host
    } catch {
        Write-Warning '桌面后台任务未安装；本次普通桌面启动仍可使用，开机后台使用前请安装桌面操作任务。'
    }

    $serviceArguments = @((Join-Path $PSScriptRoot 'start-workspace-services.mjs'), '--directory', $setupAnchor)

    if ($ProgressFile) { $serviceArguments += @('--progress-file', $ProgressFile) }

    & $setupNode @serviceArguments

    if ($LASTEXITCODE -ne 0) { throw '电脑代理或网页服务未能启动，请查看私有配置目录中的 logs。' }

    $connection = Read-SetupConfiguration connection

    if (-not $NoBrowser) { Start-Process -FilePath $connection.url }

    Write-Host ('网页地址：' + ([Uri]$connection.url).GetLeftPart([UriPartial]::Authority)) -ForegroundColor Green
    Write-Host ('电脑地址：ws://127.0.0.1:' + $connection.port)
    if (-not $ProgressFile) { Write-Host ('首次连接口令：' + $connection.token) }
    if ($NoBrowser) {
        Write-Host '网页服务已启动；手动打开网页并连接后，登录自己的 CLI 账号即可使用。'
    } else {
        Write-Host '浏览器打开后会自动填写本机连接，登录自己的 CLI 账号即可使用；配置会自动保留。'
    }
    Write-Host '手机使用电脑的局域网 IP；公网中转、邮件和语音可稍后在设置中配置。'
    Write-SetupProgress 5 '创建桌面快捷方式'
    & (Join-Path $PSScriptRoot 'install-desktop-shortcut.ps1') -Workspace $setupWorkspace
    Write-SetupProgress 6 '安装完成，桌面快捷方式已创建' -Status completed -NodePath $setupNode
} catch {
    Write-SetupProgress $script:setupStep $_.Exception.Message -Status failed

    throw
} finally {
    if ($setupLocked) { $setupLock.ReleaseMutex() }
    $setupLock.Dispose()
}
