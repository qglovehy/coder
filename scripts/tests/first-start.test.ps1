$ErrorActionPreference = 'Stop'
$testWorkspace = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$testTemporary = [IO.Path]::GetFullPath((Join-Path $env:TEMP ('coder-first-start-test-' + [Guid]::NewGuid().ToString('N'))))
$fixture = [pscustomobject]@{ Installed = $null; Downloads = 0; WrongHash = $false; Winget = $null; GitInstalled = $false; GitVerified = $true; GitInstalls = 0; GitInstallFailure = $false; KimiShell = ''; ClaudeShell = ''; BundledVerified = $true; Launch = $null }
New-Item -ItemType Directory -Path $testTemporary | Out-Null
$sourcePath = Join-Path $testWorkspace 'scripts\first-start.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($sourcePath, [ref]$tokens, [ref]$parseErrors)

if ($parseErrors.Count -gt 0) { throw ($parseErrors | Out-String) }

$runtimeAst = [Management.Automation.Language.Parser]::ParseFile((Join-Path $testWorkspace 'scripts\setup-runtime.ps1'), [ref]$tokens, [ref]$parseErrors)
if ($parseErrors.Count -gt 0) { throw ($parseErrors | Out-String) }

foreach ($name in @('Resolve-SetupDataDirectory', 'Resolve-SetupNode', 'Restore-SetupDependencies')) {
    $definition = $runtimeAst.Find({ param($item) $item -is [Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -eq $name }, $true)
    . ([scriptblock]::Create($definition.Extent.Text))
}

# Assert a test condition without installing software or touching existing user configuration.
function Assert-FirstStart {
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) { throw $Message }
}

# Capture the installer process paths without starting the installer.
function Start-Process {
    param([string]$FilePath, [string]$ArgumentList, [string]$WorkingDirectory, [string]$WindowStyle,
        [string]$RedirectStandardOutput, [string]$RedirectStandardError)

    $fixture.Launch = $PSBoundParameters
}

# Simulate Node and WinGet lookup without running real package managers.
function Get-Command {
    param([string]$Name, [string]$CommandType, [string]$ErrorAction)

    if ($Name -eq 'node.exe') { return $fixture.Installed }
    if ($Name -eq 'winget.exe') { return $fixture.Winget }

    return Microsoft.PowerShell.Core\Get-Command @PSBoundParameters
}

# Fixture executables are placeholders; they are never executed.
function Test-SetupNode {
    param([string]$Path)

    return Test-Path -LiteralPath $Path -PathType Leaf
}

# Simulate Bash discovery without executing Git or installing programs.
function Test-SetupBash {
    param([string]$Path)

    return $Path -in @((Join-Path $testTemporary 'custom-git\bin\bash.exe'), (Join-Path $testTemporary 'claude-git\bin\bash.exe')) -or ($fixture.BundledVerified -and $Path -eq (Join-Path $testTemporary 'bundled-git\usr\bin\bash.exe')) -or ($fixture.GitInstalled -and $fixture.GitVerified -and $Path -eq (Join-Path $env:LOCALAPPDATA 'Programs\Git\bin\bash.exe'))
}

# Record the fixed WinGet command and simulate its result without installing software.
# Program is the discovered WinGet executable; Arguments are passed separately.
function Invoke-SetupProgram {
    param([string]$Program, [string[]]$Arguments)

    Assert-FirstStart ($Program -eq $fixture.Winget.Source) 'Unexpected Git installer.'
    Assert-FirstStart (($Arguments -join ' ') -eq 'install --id Git.Git --exact --source winget --scope user --silent --accept-package-agreements --accept-source-agreements --disable-interactivity') 'Git must install the exact package silently for the current user.'
    $fixture.GitInstalls++

    if ($fixture.GitInstallFailure) { throw 'fixture WinGet denied' }
    $fixture.GitInstalled = $true
}

# Simulate shell configuration reads and record the verified Bash path.
# Action selects the configuration operation; ExtraArguments carries the Bash path.
function Read-SetupConfiguration {
    param([string]$Action, [string[]]$ExtraArguments = @())

    if ($Action -in @('shell', 'claude-shell')) { return [pscustomobject]@{ kimiShell = $fixture.KimiShell; claudeShell = $fixture.ClaudeShell } }
    $script:gitConfigurations.Add(($Action + ':' + $ExtraArguments[0]))
}

# Supply a fixed official-release shape; no network is used in the tests.
function Invoke-RestMethod {
    param([string]$Uri, [int]$TimeoutSec)

    Assert-FirstStart ($Uri -eq 'https://nodejs.org/dist/index.json') 'Unexpected metadata host.'

    return @([pscustomobject]@{ version = 'v24.1.0'; lts = 'fixture'; files = @('win-x64-zip', 'win-arm64-zip') })
}

# Emulate downloads with one deterministic archive and its checksum.
function Invoke-WebRequest {
    param([switch]$UseBasicParsing, [string]$Uri, [string]$OutFile, [int]$TimeoutSec)

    Assert-FirstStart ($Uri.StartsWith('https://nodejs.org/dist/v24.1.0/')) 'Unexpected package host.'

    if ($OutFile) {
        $fixture.Downloads++
        [IO.File]::WriteAllText($OutFile, 'fixture-archive')

        return
    }

    $hashFile = Join-Path $testTemporary 'checksum-fixture'
    [IO.File]::WriteAllText($hashFile, 'fixture-archive')
    $hash = (Get-FileHash -LiteralPath $hashFile -Algorithm SHA256).Hash

    if ($fixture.WrongHash) { $hash = '0' * 64 }

    return [pscustomobject]@{ Content = $hash + '  node-v24.1.0-win-x64.zip' + "`n" + $hash + '  node-v24.1.0-win-arm64.zip' }
}

# Record successful extraction without creating or executing a real runtime.
function Get-SetupDownload {
    param([string]$Uri, [string]$Destination)

    Invoke-WebRequest -Uri $Uri -OutFile $Destination
}

# Extract only the deterministic runtime fixture, never a real program.
function Expand-Archive {
    param([string]$LiteralPath, [string]$DestinationPath, [switch]$Force)

    $folder = [IO.Path]::GetFileNameWithoutExtension($LiteralPath)
    $destination = Join-Path $DestinationPath $folder
    New-Item -ItemType Directory -Path $destination -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $destination 'node.exe'), 'fixture-node')
}

# Return only the isolated fixture listener; never inspect or stop a real service.
function Get-NetTCPConnection {
    [CmdletBinding()]
    param([int]$LocalPort, [string]$State)

    return [pscustomobject]@{ OwningProcess = 123 }
}

# Return fixture process metadata for the verified copy-reuse tests.
function Get-CimInstance {
    param([string]$ClassName, [string]$Filter)

    return $script:mobileProcess
}

try {
    $offlineWorkspace = Join-Path $testTemporary '离线安装 with spaces'
    $offlineRuntime = Join-Path $offlineWorkspace 'runtime'
    $offlineModules = Join-Path $testTemporary 'archive-input'
    $offlineProtocol = Join-Path $offlineWorkspace 'packages\protocol'
    New-Item -ItemType Directory -Path (Join-Path $offlineModules 'tsx\dist'), $offlineRuntime, (Join-Path $offlineWorkspace 'node_modules'), $offlineProtocol -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $offlineModules 'tsx\dist\loader.mjs'), 'fixture-loader')
    [IO.File]::WriteAllText((Join-Path $offlineWorkspace 'node_modules\old.txt'), 'previous version')
    [IO.File]::WriteAllText((Join-Path $offlineProtocol 'package.json'), '{"name":"@coder/protocol"}')
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $offlineArchive = Join-Path $offlineRuntime 'windows-dependencies.zip'
    [IO.Compression.ZipFile]::CreateFromDirectory($offlineModules, $offlineArchive)
    $fixtureNode = (Microsoft.PowerShell.Core\Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    $offlineHash = (Get-FileHash -LiteralPath $offlineArchive -Algorithm SHA256).Hash
    $badHashRejected = $false

    try { Restore-SetupDependencies $offlineWorkspace $fixtureNode 'fixture-stamp' ('0' * 64) } catch { $badHashRejected = $true }

    Assert-FirstStart $badHashRejected 'A corrupted bundled archive must be rejected.'
    Assert-FirstStart (Test-Path -LiteralPath (Join-Path $offlineWorkspace 'node_modules\old.txt')) 'Archive rejection must preserve the old dependencies.'

    Restore-SetupDependencies $offlineWorkspace $fixtureNode 'fixture-stamp' $offlineHash

    Assert-FirstStart ((Get-Content -Raw -LiteralPath (Join-Path $offlineWorkspace 'node_modules\tsx\dist\loader.mjs')) -eq 'fixture-loader') 'Bundled dependencies must install from the local archive.'
    Assert-FirstStart ((Get-Content -Raw -LiteralPath (Join-Path $offlineWorkspace 'node_modules\.coder-dependencies.sha256')) -eq 'fixture-stamp') 'Offline install must stamp the current dependency tree.'
    Assert-FirstStart (-not (Test-Path -LiteralPath (Join-Path $offlineWorkspace 'node_modules\old.txt'))) 'Successful offline install must replace the old dependency tree.'
    Assert-FirstStart (-not (Get-ChildItem -LiteralPath $offlineWorkspace -Filter '.coder-dependencies-*' -Force)) 'Offline install must clean its staging area.'

    [IO.File]::WriteAllText((Join-Path $offlineProtocol 'updated.mjs'), 'new incremental file')
    Assert-FirstStart ((Get-Content -Raw -LiteralPath (Join-Path $offlineWorkspace 'node_modules\@coder\protocol\updated.mjs')) -eq 'new incremental file') 'Installed protocol must follow incremental application files.'
    [IO.Directory]::Delete((Join-Path $offlineWorkspace 'node_modules\@coder\protocol'))

    $missingRuntimeRejected = $false
    try { Resolve-SetupNode $offlineWorkspace -Workspace $offlineWorkspace -BundledOnly } catch { $missingRuntimeRejected = $true }
    Assert-FirstStart ($missingRuntimeRejected -and $fixture.Downloads -eq 0) 'A packaged install must never download a missing Node runtime.'

    $cliInstall = $ast.Find({ param($item) $item -is [Management.Automation.Language.CommandAst] -and $item.Extent.Text -like '*Invoke-SetupProgram*--include=optional*' }, $true)
    Assert-FirstStart ($null -eq $cliInstall) 'First start must not install optional CLI packages.'
    Assert-FirstStart (-not $ast.Extent.Text.Contains('@vegamo/deepcode-cli')) 'Deep Code must be downloaded from settings.'
    Assert-FirstStart ($ast.Extent.Text.Contains('prepare-bundled-codex')) 'First start must validate bundled Codex.'

    $progressDefinition = $ast.Find({ param($item) $item -is [Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -eq 'Write-SetupProgress' }, $true)
    . ([scriptblock]::Create($progressDefinition.Extent.Text))
    $ProgressFile = Join-Path $testTemporary 'progress.json'
    $setupDirectory = $testTemporary

    foreach ($step in 0..6) {
        Write-SetupProgress $step '中文安装进度' -Status $(if ($step -eq 6) { 'completed' } else { 'running' })
        $progress = Get-Content -LiteralPath $ProgressFile -Encoding UTF8 -Raw | ConvertFrom-Json
        Assert-FirstStart ($progress.step -eq $step -and $progress.detail -eq '中文安装进度') 'Progress must replace the previous file and preserve UTF-8 on Windows PowerShell.'
        Assert-FirstStart (-not (Test-Path -LiteralPath ($ProgressFile + '.next'))) 'Atomic progress replacement left a pending file.'
    }
    Write-SetupProgress 3 '模拟失败' -Status failed
    Assert-FirstStart ((Get-Content -LiteralPath $ProgressFile -Encoding UTF8 -Raw | ConvertFrom-Json).status -eq 'failed') 'Installation errors must preserve a readable failure state.'

    $launcherAst = [Management.Automation.Language.Parser]::ParseFile((Join-Path $testWorkspace 'scripts\show-installer.ps1'), [ref]$tokens, [ref]$parseErrors)
    Assert-FirstStart ($parseErrors.Count -eq 0) 'Installer launcher could not be parsed.'
    $definition = $launcherAst.Find({ param($item) $item -is [Management.Automation.Language.FunctionDefinitionAst] -and $item.Name -eq 'Assert-InstallerFiles' }, $true)
    . ([scriptblock]::Create($definition.Extent.Text))
    $deliveryFixture = Join-Path $testTemporary '中文安装目录 with spaces'
    New-Item -ItemType Directory -Path $deliveryFixture | Out-Null
    $missingManifest = $false

    try { Assert-InstallerFiles $deliveryFixture } catch { $missingManifest = $_.Exception.Message.Contains('delivery-files.json') }

    Assert-FirstStart $missingManifest 'Missing delivery manifest must fail before launching installation.'
    $requiredFiles = Get-Content -LiteralPath (Join-Path $testWorkspace 'scripts\delivery-files.json') -Encoding UTF8 -Raw | ConvertFrom-Json

    foreach ($name in $requiredFiles) {
        $path = Join-Path $deliveryFixture $name
        New-Item -ItemType Directory -Path (Split-Path -Parent $path) -Force | Out-Null
        [IO.File]::WriteAllText($path, 'fixture-only')
    }
    Copy-Item -LiteralPath (Join-Path $testWorkspace 'scripts\delivery-files.json') -Destination (Join-Path $deliveryFixture 'scripts\delivery-files.json')
    Assert-InstallerFiles $deliveryFixture

    foreach ($name in @('scripts/show-installer.ps1', 'scripts/setup-runtime.ps1', 'scripts/installer/installer.js')) {
        $path = Join-Path $deliveryFixture $name
        Remove-Item -LiteralPath $path
        $rejectedDelivery = $false

        try { Assert-InstallerFiles $deliveryFixture } catch { $rejectedDelivery = $_.Exception.Message.Contains($name) }

        Assert-FirstStart $rejectedDelivery ('Missing required delivery file was accepted: ' + $name)
        [IO.File]::WriteAllText($path, 'fixture-only')
    }

    $anchor = Join-Path $testTemporary 'removed data'
    $target = Join-Path $testTemporary '迁移盘\.coder'
    $id = [Guid]::NewGuid().ToString()
    $marker = Join-Path $target '.coder-migration-origin.json'
    Assert-FirstStart ((Resolve-SetupDataDirectory $anchor) -eq $anchor) 'Unmigrated installs must still use the original directory.'
    [IO.File]::WriteAllText(($anchor + '.location.json'), (@{ id = $id; target = $target; previous = @($anchor) } | ConvertTo-Json))
    $offline = $false
    try { Resolve-SetupDataDirectory $anchor } catch { $offline = $_.Exception.Message.Contains('数据盘未连接') }
    Assert-FirstStart $offline 'An offline migration disk must not fall back to the original directory.'
    New-Item -ItemType Directory -Path $target -Force | Out-Null
    [IO.File]::WriteAllText($marker, (@{ id = 'wrong-id'; target = $target; source = $anchor } | ConvertTo-Json))
    $unverified = $false
    try { Resolve-SetupDataDirectory $anchor } catch { $unverified = $_.Exception.Message.Contains('无法验证') }
    Assert-FirstStart $unverified 'The migrated directory must match its ownership marker.'
    [IO.File]::WriteAllText($marker, (@{ id = $id; target = $target; source = $anchor } | ConvertTo-Json))

    foreach ($name in @('show-installer.ps1', 'setup-runtime.ps1')) {
        Copy-Item -LiteralPath (Join-Path $testWorkspace ('scripts\' + $name)) -Destination (Join-Path $deliveryFixture ('scripts\' + $name)) -Force
    }
    Add-Content -LiteralPath (Join-Path $deliveryFixture 'scripts\setup-runtime.ps1') -Value 'function Resolve-SetupNode { param($Directory, $Workspace) Assert-FirstStart ($Directory -eq $target) "Runtime lookup must use the active data disk."; return "fixture-node.exe" }'
    $previousConfig = $env:CODER_CONFIG_DIR
    $env:CODER_CONFIG_DIR = $anchor
    try {
        & (Join-Path $deliveryFixture 'scripts\show-installer.ps1') -AutoStart
        Assert-FirstStart ($fixture.Launch.ArgumentList.EndsWith(' --open')) 'Desktop startup must work even when the original data directory has been removed.'
        Assert-FirstStart ($fixture.Launch.RedirectStandardOutput -eq (Join-Path $target 'logs\installer.out.log')) 'Installer output must follow the active data disk.'
        Assert-FirstStart ($fixture.Launch.RedirectStandardError -eq (Join-Path $target 'logs\installer.err.log')) 'Installer errors must follow the active data disk.'
        Assert-FirstStart (-not (Test-Path -LiteralPath $anchor)) 'Installer startup must not recreate the original data directory.'
    } finally {
        $env:CODER_CONFIG_DIR = $previousConfig
    }

    Assert-FirstStart (-not (Get-Content -LiteralPath $sourcePath -Raw).Contains('prepare-git')) 'Installer must not prepare Git.'

    Write-Host 'First-start tests passed.'
} finally {
    $boundary = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\') + '\'

    if (-not $testTemporary.StartsWith($boundary, [StringComparison]::OrdinalIgnoreCase) -or (Split-Path -Leaf $testTemporary) -notlike 'coder-first-start-test-*') { throw 'Refusing cleanup outside the isolated test directory.' }

    Remove-Item -LiteralPath $testTemporary -Recurse -Force
}
