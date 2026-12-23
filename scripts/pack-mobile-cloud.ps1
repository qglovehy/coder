param(
    [string]$HBuilderXPath = 'D:\HBuilderX',
    [string]$ConfigPath,
    [string]$NodePath = 'node',
    [string]$OutputDirectory = [Environment]::GetFolderPath('Desktop'),
    [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'
$packWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$mobileProject = Join-Path $packWorkspace 'apps\mobile'
$cliPath = Join-Path $HBuilderXPath 'cli.exe'
$artifactScript = Join-Path $PSScriptRoot 'mobile-cloud-artifact.ps1'

[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

if ($ConfigPath) {
    $ConfigPath = [IO.Path]::GetFullPath($ConfigPath)
}

$legacyConfiguration = Join-Path $mobileProject 'pack.android.local.json'

if (-not $ConfigPath -or $ConfigPath.Equals($legacyConfiguration, [StringComparison]::OrdinalIgnoreCase)) {
    $configurationArguments = @((Join-Path $packWorkspace 'config\local.mjs'), 'mobile-pack')

    if ($ConfigPath) {
        $configurationArguments += $ConfigPath
    }

    $ConfigPath = & $NodePath @configurationArguments

    if ($LASTEXITCODE -ne 0) {
        throw '无法读取 Android 打包配置位置。'
    }
}

$ConfigPath = [IO.Path]::GetFullPath($ConfigPath)

foreach ($requiredFile in @($cliPath, $ConfigPath, $artifactScript)) {
    if (-not (Test-Path -LiteralPath $requiredFile -PathType Leaf)) {
        throw ('找不到云打包所需文件：' + $requiredFile)
    }
}

$OutputDirectory = [IO.Path]::GetFullPath($OutputDirectory)

if (-not (Test-Path -LiteralPath $OutputDirectory -PathType Container)) {
    throw ('安装包保存目录不存在：' + $OutputDirectory)
}

. $artifactScript

try {
    $configuration = Get-Content -LiteralPath $ConfigPath -Encoding UTF8 -Raw | ConvertFrom-Json
} catch {
    throw ('云打包配置不是有效 JSON，请检查：' + $ConfigPath)
}

if ($configuration.platform -ne 'android' -or [string]$configuration.android.androidpacktype -ne '3') {
    throw '此快捷方式使用 Android 云端证书，请将 platform 设为 android，android.androidpacktype 设为 3。'
}

if ($null -eq $configuration.android.channels -or $configuration.android.channels -ne '') {
    throw '渠道包必须为“无”，请将 android.channels 设为空字符串。'
}

if (-not $configuration.project) {
    throw '请在配置文件中设置 project 为 .，指向当前 mobile 项目。'
}

$configuredProject = $mobileProject

if ($configuration.project -ne '.') {
    $configuredProject = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $ConfigPath) $configuration.project))
}

if ($configuredProject.TrimEnd('\') -ne $mobileProject.TrimEnd('\')) {
    throw '云打包配置必须指向当前仓库的 apps/mobile 项目。'
}

try {
    $manifest = Get-Content -LiteralPath (Join-Path $mobileProject 'src\manifest.json') -Encoding UTF8 -Raw | ConvertFrom-Json
} catch {
    throw '无法读取 mobile 的 manifest.json，请检查配置文件格式。'
}

if ([string]::IsNullOrWhiteSpace([string]$manifest.appid)) {
    throw '请在 apps/mobile/src/manifest.json 中配置有效的 uni-app AppID。'
}

$manifestPackageName = [string]$manifest.'app-plus'.distribute.android.packagename

if ([string]::IsNullOrWhiteSpace($manifestPackageName)) {
    throw '请在 apps/mobile/src/manifest.json 中配置 Android 包名。'
}

if ($configuration.android.packagename -ne $manifestPackageName) {
    throw ('Android 包名不一致：打包配置为“{0}”，manifest.json 为“{1}”。请修改配置文件：{2}' -f $configuration.android.packagename, $manifestPackageName, $ConfigPath)
}

Write-Host ('项目：' + $mobileProject)
Write-Host ('配置：' + $ConfigPath)
Write-Host '打包方式：Android 在线云打包；云端证书；渠道包“无”。'
Write-Host ('APK 保存到：' + $OutputDirectory)

if ($CheckOnly) {
    $compilerEntry = Join-Path $mobileProject 'node_modules\@dcloudio\vite-plugin-uni\bin\uni.js'

    if (-not (Test-Path -LiteralPath $compilerEntry -PathType Leaf)) {
        throw 'mobile 缺少 HBuilderX 所需编译器，实际打包时会自动恢复依赖。'
    }

    Write-Host '配置校验通过，未启动编译或提交云打包。' -ForegroundColor Green

    return
}

$packMutex = New-Object Threading.Mutex($false, 'Local\CodeRMobileCloudPack')
$lockAcquired = $false
$runtimeConfig = $null

try {
    try {
        $lockAcquired = $packMutex.WaitOne(0)
    } catch [Threading.AbandonedMutexException] {
        $lockAcquired = $true
    }

    if (-not $lockAcquired) {
        throw '已有一个快捷方式正在执行云打包，请等待完成，不要重复提交。'
    }

    & $NodePath (Join-Path $PSScriptRoot 'setup-hbuilder.mjs') | Out-Host

    if ($LASTEXITCODE -ne 0) {
        throw 'APP 编译依赖准备失败，未提交云打包。请查看 npm 输出。'
    }

    Wait-MobileCloudIdeReady -CliPath $cliPath -ProjectPath $mobileProject

    # 项目导入就绪不代表 uni-app 打包插件已激活；先只读查询，避免冷启动时提交失败。
    Wait-MobileCloudPackReady -CliPath $cliPath -ProjectPath $mobileProject

    $configuration.project = $mobileProject
    $runtimeDirectory = Join-Path $mobileProject 'unpackage\cloud-pack'

    New-Item -ItemType Directory -Path $runtimeDirectory -Force | Out-Null

    $runtimeConfig = Join-Path $runtimeDirectory 'pack.android.runtime.json'

    [IO.File]::WriteAllText($runtimeConfig, ($configuration | ConvertTo-Json -Depth 20), (New-Object Text.UTF8Encoding($false)))

    $packStartedAt = Get-Date

    & $cliPath pack --config $runtimeConfig 2>&1 | Tee-Object -Variable packSubmissionOutput

    Assert-MobileCloudPackSubmission -Lines $packSubmissionOutput -ExitCode $LASTEXITCODE

    $result = Wait-MobileCloudPackResult -CliPath $cliPath -ProjectPath $mobileProject -StartedAt $packStartedAt
    $version = [string]$manifest.versionName -replace '[^a-zA-Z0-9._-]', '_'
    $apkName = 'CodeR-' + $version + '-' + $result.Time.ToString('yyyyMMdd-HHmmss') + '.apk'
    $apkPath = Join-Path $OutputDirectory $apkName

    Write-Host '云打包成功，正在下载本轮 APK…'

    $savedPath = Save-MobileCloudApk -Url $result.Url -Destination $apkPath

    Write-Host ('APK 已保存：' + $savedPath) -ForegroundColor Green
} finally {
    if ($runtimeConfig -and (Test-Path -LiteralPath $runtimeConfig -PathType Leaf)) {
        Remove-Item -LiteralPath $runtimeConfig
    }

    if ($lockAcquired) {
        $packMutex.ReleaseMutex()
    }

    $packMutex.Dispose()
}
