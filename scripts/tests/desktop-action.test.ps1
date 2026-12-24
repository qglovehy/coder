$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$temporary = [IO.Path]::GetFullPath((Join-Path $env:TEMP ('coder-desktop-test-' + [Guid]::NewGuid().ToString('N'))))
New-Item -ItemType Directory -Path $temporary | Out-Null
$source = Join-Path $root 'scripts\open-desktop-resource.ps1'
$helper = Join-Path $temporary 'desktop-action.ps1'
Copy-Item -LiteralPath (Join-Path $root 'scripts\desktop-action.ps1') -Destination $helper
$workbenchScriptDirectory = Join-Path $temporary 'workbench fixture\scripts'
New-Item -ItemType Directory -Path $workbenchScriptDirectory -Force | Out-Null
foreach ($name in @('open-desktop-resource.ps1', 'desktop-action.ps1', 'desktop-action.vbs', 'select-directory.ps1', 'select-desktop-file.ps1', 'open-local-workbench.ps1', 'setup-runtime.ps1')) {
    Copy-Item -LiteralPath (Join-Path $root ('scripts\' + $name)) -Destination $workbenchScriptDirectory
}
$workbenchSource = Join-Path $workbenchScriptDirectory 'open-desktop-resource.ps1'
$workbenchEntry = Join-Path $workbenchScriptDirectory 'desktop-mode.mjs'
[IO.File]::WriteAllText($workbenchEntry, @'
console.log(JSON.stringify({
  mode: process.argv[2],
  url: process.env.CODER_DESKTOP_URL,
  directory: process.env.CODER_CONFIG_DIR
}))
'@)
$desktopFixture = [pscustomobject]@{ Session = 1; Opened = @(); InvalidTask = $false; StartedTasks = 0; LoginArguments = @(); SelectedPath = "C:\项目目录\测试's & tools"; Cancelled = $false; PickerFailure = $false; PickerDisposed = 0; OwnerDisposed = 0; SettingsUpdates = 0; TaskDirectory = $temporary }
Add-Type -TypeDefinition @'
using System;

namespace CodeR {
    public static class DesktopFileSelection {
        public static string SelectedPath;
        public static IntPtr ShownWindow;
        public static bool BlockForeground;
        public static void Select(string path) { SelectedPath = path; }
        public static bool Show(IntPtr window) { ShownWindow = window; return !BlockForeground; }
    }
}
'@

# Verify Condition without starting real desktop processes; Message describes the check.
function Assert-DesktopCheck {
    param([bool]$Condition, [string]$Message)

    if (-not $Condition) { throw $Message }
}

# Return the simulated caller session for the supplied process Id.
function Get-Process {
    param([int]$Id)

    return [pscustomobject]@{ SessionId = $desktopFixture.Session }
}

# Record the requested target FilePath without creating a process.
function Start-Process {
    param([string]$FilePath, [string]$ErrorAction, [string]$ArgumentList, [string]$WindowStyle)

    $desktopFixture.Opened += $FilePath
    if ($ArgumentList) {
        Assert-DesktopCheck ($WindowStyle -eq 'Normal') 'CLI login must open an interactive terminal.'
        $desktopFixture.LoginArguments += $ArgumentList
    }
}

# Provide the expected normal interactive task, including Windows-normalized account names.
function Get-ScheduledTask {
    param([string]$TaskName, [string]$ErrorAction)

    $executable = Join-Path $env:SystemRoot 'System32\wscript.exe'

    if ($desktopFixture.InvalidTask) { $executable = 'unexpected.exe' }

    return [pscustomobject]@{
        Principal = [pscustomobject]@{ UserId = [Security.Principal.WindowsIdentity]::GetCurrent().Name; RunLevel = 'Limited'; LogonType = 'Interactive' }
        Settings = [pscustomobject]@{ ExecutionTimeLimit = 'PT1M' }
        Actions = @([pscustomobject]@{ Execute = $executable; Arguments = '//B //NoLogo "' + (Join-Path $desktopFixture.TaskDirectory 'desktop-action.vbs') + '"' })
    }
}

# Emulate constructing a desktop action in the supplied WorkingDirectory.
function New-ScheduledTaskAction {
    param([string]$Execute, [string]$Argument, [string]$WorkingDirectory)

    Assert-DesktopCheck ($Argument -eq ('//B //NoLogo "' + (Join-Path $WorkingDirectory 'desktop-action.vbs') + '"')) 'Task action must use the fixed launcher.'
    return [pscustomobject]@{ WorkingDirectory = $WorkingDirectory }
}

# Record the validated task's Action and Settings changes without updating the real scheduler.
function Set-ScheduledTask {
    param([string]$TaskName, $Action, $Settings, [string]$ErrorAction)

    if ($Action) {
        $desktopFixture.TaskDirectory = $Action.WorkingDirectory
    }
    if ($Settings) {
        Assert-DesktopCheck ($Settings.ExecutionTimeLimit -eq 'PT6M') 'Directory selection must allow user interaction.'
        $desktopFixture.SettingsUpdates++
    }
}

# Substitute only UI construction; TypeName and ArgumentList preserve all other framework objects.
function New-Object {
    param([string]$TypeName, [object[]]$ArgumentList, [string]$ComObject)

    if ($ComObject -eq 'Shell.Application') {
        $shell = [pscustomobject]@{}
        $shell | Add-Member ScriptMethod Windows {
            $path = [CodeR.DesktopFileSelection]::SelectedPath
            $folder = [IO.Path]::GetDirectoryName($path)

            foreach ($handle in @(123, 456)) {
                $selectedPath = if ($handle -eq 123) { Join-Path $folder 'other.txt' } else { $path }
                $document = [pscustomobject]@{
                    Folder = @{ Self = @{ Path = $folder } }
                    Selected = $selectedPath
                }
                $document | Add-Member ScriptMethod SelectedItems {
                    $selection = [pscustomobject]@{ Count = 1; Selected = $this.Selected }
                    $selection | Add-Member ScriptMethod Item {
                        param([int]$Index)

                        return @{ Path = $this.Selected }
                    }
                    return $selection
                }
                [pscustomobject]@{ FullName = 'C:\Windows\explorer.exe'; Document = $document; HWND = $handle }
            }
        }
        return $shell
    }

    if ($TypeName -eq 'CodeR.NativeDirectoryDialog') {
        $dialog = [pscustomobject]@{}
        $dialog | Add-Member ScriptMethod ShowDialog {
            param($Owner)

            Assert-DesktopCheck ($Owner -eq [IntPtr]123) 'The Explorer picker must receive the foreground owner handle.'

            if ($desktopFixture.PickerFailure) {
                throw 'Native directory picker failed.'
            }

            if ($desktopFixture.Cancelled) {
                return $null
            }

            return $desktopFixture.SelectedPath
        }
        $dialog | Add-Member ScriptMethod Dispose { $desktopFixture.PickerDisposed++ }

        return $dialog
    }

    if ($TypeName -eq 'System.Windows.Forms.Form') {
        $owner = [pscustomobject]@{ TopMost = $false; ShowInTaskbar = $true; Opacity = 1; Shown = $false; Activated = $false }
        $owner | Add-Member ScriptMethod Show {
            Assert-DesktopCheck ($this.TopMost -and -not $this.ShowInTaskbar -and $this.Opacity -eq 0) 'The owner must be transparent and topmost before it is shown.'
            $this.Shown = $true
        }
        $owner | Add-Member ScriptMethod Activate {
            Assert-DesktopCheck $this.Shown 'The owner must be shown before activation.'
            $this.Activated = $true
        }
        $owner | Add-Member ScriptProperty Handle {
            Assert-DesktopCheck ($this.Shown -and $this.Activated) 'The picker must own a shown and activated topmost window to stay above the browser.'

            return [IntPtr]123
        }
        $owner | Add-Member ScriptMethod Dispose { $desktopFixture.OwnerDisposed++ }

        return $owner
    }

    return Microsoft.PowerShell.Utility\New-Object -TypeName $TypeName -ArgumentList $ArgumentList
}

# Execute the real helper in this isolated scope; TaskName identifies the task under test.
function Start-ScheduledTask {
    param([string]$TaskName, [string]$ErrorAction)

    $desktopFixture.StartedTasks++
    & (Join-Path $desktopFixture.TaskDirectory 'desktop-action.ps1')
}

try {
    foreach ($name in @('open-desktop-resource.ps1', 'desktop-action.ps1', 'install-desktop-action.ps1', 'select-directory.ps1', 'open-local-workbench.ps1')) {
        $path = Join-Path $root ('scripts\' + $name)
        $bytes = [IO.File]::ReadAllBytes($path)
        Assert-DesktopCheck ($bytes[0] -eq 239 -and $bytes[1] -eq 187 -and $bytes[2] -eq 191) ('Windows PowerShell UTF-8 BOM required: ' + $name)
        $tokens = $null
        $errors = $null
        [void][Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$errors)
        Assert-DesktopCheck ($errors.Count -eq 0) ('Script parse failed: ' + $name)
    }

    & $source -Kind configuration -ConfigDirectory $temporary
    Assert-DesktopCheck ($desktopFixture.Opened[-1] -eq $temporary) 'Interactive configuration path was not opened.'
    Assert-DesktopCheck ($desktopFixture.StartedTasks -eq 0) 'Foreground operation must not create a scheduled request.'

    [IO.File]::WriteAllText($helper, "throw 'outdated helper without Claude login'", (New-Object Text.UTF8Encoding($true)))
    [IO.File]::WriteAllText((Join-Path $temporary 'desktop-action.vbs'), 'outdated launcher', (New-Object Text.UTF8Encoding($false)))
    $desktopFixture.Session = 0
    & $source -Kind configuration -ConfigDirectory $temporary
    Assert-DesktopCheck ($desktopFixture.StartedTasks -eq 1) 'Background operation did not use the desktop task.'
    Assert-DesktopCheck ($desktopFixture.Opened[-1] -eq $temporary) 'Background helper did not open the expected folder.'
    Assert-DesktopCheck ((Get-FileHash -LiteralPath $helper).Hash -eq (Get-FileHash -LiteralPath (Join-Path $root 'scripts/desktop-action.ps1')).Hash) 'A stale private helper must refresh before dispatch after an update.'
    Assert-DesktopCheck ((Get-FileHash -LiteralPath (Join-Path $temporary 'desktop-action.vbs')).Hash -eq (Get-FileHash -LiteralPath (Join-Path $root 'scripts/desktop-action.vbs')).Hash) 'A stale private launcher must refresh before dispatch.'

    $activeConfig = Join-Path $temporary 'migrated data'
    $oldDirectory = Join-Path $temporary 'removed directory'
    $desktopFixture.TaskDirectory = $oldDirectory
    $rejected = $false
    try { & $source -Kind configuration -ConfigDirectory $activeConfig } catch { $rejected = $true }
    Assert-DesktopCheck ($rejected -and $desktopFixture.StartedTasks -eq 1) 'An unrelated desktop task must be rejected before dispatch.'

    $env:CODER_DESKTOP_ACTION_PREVIOUS = ConvertTo-Json -InputObject @($oldDirectory) -Compress
    try {
        & $source -Kind configuration -ConfigDirectory $activeConfig
        & $source -Kind configuration -ConfigDirectory $activeConfig
        Assert-DesktopCheck ($desktopFixture.Opened[-1] -eq $activeConfig -and $desktopFixture.TaskDirectory -eq $activeConfig) 'The scheduled task must follow the migrated configuration.'
        Assert-DesktopCheck (Test-Path -LiteralPath (Join-Path $activeConfig 'desktop-result.json')) 'A migrated desktop request must write its result to the active data directory.'
        Assert-DesktopCheck (-not (Test-Path -LiteralPath $oldDirectory)) 'Desktop requests must not recreate the removed directory.'
    } finally {
        Remove-Item Env:\CODER_DESKTOP_ACTION_PREVIOUS
        $desktopFixture.TaskDirectory = $temporary
    }

    $env:CODER_DESKTOP_URL = 'https://auth.openai.com/test-login'
    & $source -Kind codexLogin -ConfigDirectory $temporary
    Assert-DesktopCheck ($desktopFixture.Opened[-1] -eq $env:CODER_DESKTOP_URL) 'Codex browser operation did not reach the interactive helper.'

    foreach ($session in @(0, 1)) {
        $desktopFixture.Session = $session

        $env:CODER_DESKTOP_URL = Join-Path $temporary '笔记 [1], #2 & tools.cmd'
        [IO.File]::WriteAllText($env:CODER_DESKTOP_URL, '')
        $openedBefore = $desktopFixture.Opened.Count
        [CodeR.DesktopFileSelection]::SelectedPath = $null
        [CodeR.DesktopFileSelection]::ShownWindow = [IntPtr]::Zero
        & $source -Kind chatFileSelect -ConfigDirectory $temporary
        Assert-DesktopCheck ($desktopFixture.Opened.Count -eq $openedBefore -and [CodeR.DesktopFileSelection]::SelectedPath -ceq $env:CODER_DESKTOP_URL) 'The Windows shell must select the exact file, including punctuation.'
        Assert-DesktopCheck ([CodeR.DesktopFileSelection]::ShownWindow -eq [IntPtr]456) 'Only the Explorer window that confirms the exact selection may be brought forward.'

        $env:CODER_DESKTOP_URL = $temporary
        & $source -Kind chatFileFolder -ConfigDirectory $temporary
        Assert-DesktopCheck ($desktopFixture.Opened[-1] -eq $temporary) 'Folder links must still open the folder.'

        foreach ($destination in @('', '&desktopPet=pending', '&desktopPet=settings', '&desktopPet=knowledge')) {
            $env:CODER_DESKTOP_URL = 'http://127.0.0.1:9012/#/pages/workspace/index?localSetup=fixture' + $destination
            $openedBefore = $desktopFixture.Opened.Count
            $result = (& $workbenchSource -Kind desktopPetWorkbench -ConfigDirectory $temporary) | ConvertFrom-Json
            Assert-DesktopCheck ($result.mode -eq '--open-workbench' -and $result.url -eq $env:CODER_DESKTOP_URL -and $result.directory -eq $temporary) 'The desktop launcher must receive the original workbench route and active config directory.'
            Assert-DesktopCheck ($desktopFixture.Opened.Count -eq $openedBefore) 'The workbench must not separately open the system browser.'
        }

        $env:CODER_DESKTOP_URL = 'http://192.0.2.4:9012/#/pages/workspace/index?localSetup=fixture'
        $openedBefore = $desktopFixture.Opened.Count
        $rejected = $false
        try { & $source -Kind desktopPetWorkbench -ConfigDirectory $temporary } catch { $rejected = $true }
        Assert-DesktopCheck ($rejected -and $desktopFixture.Opened.Count -eq $openedBefore) 'The desktop workbench must reject non-loopback URLs.'

        foreach ($provider in @('claude')) {
            $loginScript = Join-Path $temporary ('login-' + $provider + '.ps1')
            [IO.File]::WriteAllText($loginScript, 'fixture-only-login-script', (New-Object Text.UTF8Encoding($true)))
            & $source -Kind ($provider + 'Login') -ConfigDirectory $temporary
            Assert-DesktopCheck ($desktopFixture.LoginArguments[-1].Contains('"' + $loginScript + '"')) 'CLI login must use the fixed private script.'
        }
    }

    $desktopFixture.Session = 1
    $env:CODER_DESKTOP_URL = Join-Path $temporary '笔记 [1], #2 & tools.cmd'
    [CodeR.DesktopFileSelection]::BlockForeground = $true
    $reportedFailure = $false
    try {
        & $source -Kind chatFileSelect -ConfigDirectory $temporary
    } catch {
        $reportedFailure = $_.Exception.Message -like '*did not show the folder*'
    } finally {
        [CodeR.DesktopFileSelection]::BlockForeground = $false
    }
    Assert-DesktopCheck $reportedFailure 'Selecting a file in a window that did not come forward must report failure.'

    foreach ($session in @(0, 1)) {
        $desktopFixture.Session = $session

        foreach ($cancelled in @($false, $true)) {
            $desktopFixture.Cancelled = $cancelled
            $selection = (& $source -Kind directoryPicker -ConfigDirectory $temporary) | ConvertFrom-Json

            if ($cancelled) {
                Assert-DesktopCheck ($null -eq $selection.path) 'Cancellation must return null without opening a project.'
            } else {
                Assert-DesktopCheck ($selection.path -eq $desktopFixture.SelectedPath) 'Directory selection must preserve Unicode and special characters.'
            }
        }
    }

    foreach ($session in @(0, 1)) {
        $desktopFixture.Session = $session
        $desktopFixture.PickerFailure = $true
        $rejected = $false

        try {
            & $source -Kind directoryPicker -ConfigDirectory $temporary
        } catch {
            $rejected = $true
        }

        Assert-DesktopCheck $rejected 'Native picker failures must reach the caller.'
    }

    $desktopFixture.PickerFailure = $false
    Assert-DesktopCheck ($desktopFixture.PickerDisposed -eq 6) 'Every directory window must release native resources, including failures.'
    Assert-DesktopCheck ($desktopFixture.OwnerDisposed -eq 6) 'Every transparent owner must be disposed after selection, cancellation or failure.'
    Assert-DesktopCheck ($desktopFixture.SettingsUpdates -eq 3) 'Background selection must refresh old desktop task time limits.'

    . (Join-Path $root 'scripts\select-directory.ps1')
    Initialize-CodeRDirectoryDialog -ConfigDirectory $temporary -PrepareOnly
    $pickerCache = @(Get-ChildItem -LiteralPath $temporary -Filter 'desktop-picker-*.dll' -File)
    Assert-DesktopCheck ($pickerCache.Count -eq 1) 'Interactive and scheduled requests must share one compiled picker.'
    $pickerCacheStamp = $pickerCache[0].LastWriteTimeUtc
    $cacheProbe = Join-Path $temporary 'reuse-picker.ps1'
    [IO.File]::WriteAllText($cacheProbe, @'
param([string]$Helper, [string]$Directory)
$ErrorActionPreference = 'Stop'
. $Helper

function Add-Type { throw 'A prepared picker must not start the compiler again.' }
Initialize-CodeRDirectoryDialog -ConfigDirectory $Directory -PrepareOnly
$picker = Get-ChildItem -LiteralPath $Directory -Filter 'desktop-picker-*.dll' -File
[void][Reflection.Assembly]::Load([IO.File]::ReadAllBytes($picker.FullName))
if (-not ('CodeR.NativeDirectoryDialog' -as [type])) {
    throw 'The cached picker type could not be loaded.'
}
'@)
    $nativePowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    & $nativePowerShell -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File $cacheProbe -Helper (Join-Path $root 'scripts\select-directory.ps1') -Directory $temporary
    Assert-DesktopCheck ($LASTEXITCODE -eq 0) 'A fresh desktop process must load the picker without running the compiler.'
    Assert-DesktopCheck ((Get-Item -LiteralPath $pickerCache[0].FullName).LastWriteTimeUtc -eq $pickerCacheStamp) 'Reopening the picker must reuse the cached binary.'

    # Construct the real COM dialog without showing a window, checking Windows PowerShell 5.1 interop.
    $nativeDialog = Microsoft.PowerShell.Utility\New-Object -TypeName CodeR.NativeDirectoryDialog

    try {
        Assert-DesktopCheck ($nativeDialog -is [IDisposable]) 'The Explorer dialog must own disposable COM resources.'
    } finally {
        $nativeDialog.Dispose()
        $nativeDialog.Dispose()
    }

    $desktopFixture.Session = 0

    $desktopFixture.InvalidTask = $true
    $rejected = $false

    try { & $source -Kind configuration -ConfigDirectory $temporary } catch {
        $rejected = $true
        Assert-DesktopCheck ($_.Exception.Message -ne 'ScriptHalted') 'A failed desktop request must retain the original reason.'
    }

    Assert-DesktopCheck $rejected 'Task identity mismatch was not rejected.'
    $desktopFixture.InvalidTask = $false
    $env:CODER_DESKTOP_URL = 'https://invalid.example.com/login'
    $rejected = $false

    try { & $source -Kind codexLogin -ConfigDirectory $temporary } catch { $rejected = $true }

    Assert-DesktopCheck $rejected 'Non-official login URL was not rejected.'

    # Use a harmless helper to verify the real GUI script host and paths containing spaces.
    $hostFixtureDirectory = Join-Path $temporary 'script host fixture'
    New-Item -ItemType Directory -Path $hostFixtureDirectory | Out-Null
    Copy-Item -LiteralPath (Join-Path $root 'scripts\desktop-action.vbs') -Destination (Join-Path $hostFixtureDirectory 'desktop-action.vbs')
    [IO.File]::WriteAllText((Join-Path $hostFixtureDirectory 'desktop-action.ps1'), '[IO.File]::WriteAllText((Join-Path $PSScriptRoot ''opened.txt''), ''hidden-launch-ok'')', (New-Object Text.UTF8Encoding($true)))
    $startInfo = New-Object Diagnostics.ProcessStartInfo
    $startInfo.FileName = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $startInfo.Arguments = '//B //NoLogo "' + (Join-Path $hostFixtureDirectory 'desktop-action.vbs') + '"'
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $hostProcess = [Diagnostics.Process]::Start($startInfo)

    try {
        Assert-DesktopCheck ($hostProcess.WaitForExit(5000)) 'Hidden GUI host timed out.'
        Assert-DesktopCheck ($hostProcess.ExitCode -eq 0) 'Hidden GUI host failed.'
        Assert-DesktopCheck ((Get-Content -LiteralPath (Join-Path $hostFixtureDirectory 'opened.txt') -Raw) -eq 'hidden-launch-ok') 'Hidden host did not run its fixed helper.'
    } finally {
        if (-not $hostProcess.HasExited) { $hostProcess.Kill() }
        $hostProcess.Dispose()
    }

    Write-Output 'Desktop launcher checks passed: BOM, foreground/background, GUI host, normalized account identity, folder, browser and task/URL rejection.'
} finally {
    Remove-Item Env:CODER_DESKTOP_URL -ErrorAction SilentlyContinue
    $boundary = [IO.Path]::GetFullPath($env:TEMP).TrimEnd('\') + '\'

    if (-not $temporary.StartsWith($boundary, [StringComparison]::OrdinalIgnoreCase) -or (Split-Path -Leaf $temporary) -notlike 'coder-desktop-test-*') {
        throw 'Refusing cleanup outside the isolated test directory.'
    }

    Remove-Item -LiteralPath $temporary -Recurse -Force
}
