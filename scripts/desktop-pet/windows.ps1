param(
    [Parameter(Mandatory = $true)][string]$ConfigDirectory,
    [switch]$VerifyAssets
)

$ErrorActionPreference = 'Stop'
[AppContext]::SetSwitch('Switch.System.Windows.DoNotScaleForDpiChanges', $false)
Add-Type -Namespace CodeR -Name PetWindowPosition -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)]
public struct Point { public int X, Y; }

[StructLayout(LayoutKind.Sequential)]
private struct Rect { public int Left, Top, Right, Bottom; }

[StructLayout(LayoutKind.Sequential)]
private struct MonitorInfo { public int Size; public Rect Bounds, Work; public int Flags; }

[DllImport("user32.dll")]
public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
[DllImport("user32.dll")]
public static extern bool GetCursorPos(out Point point);
[DllImport("user32.dll")]
private static extern bool GetWindowRect(IntPtr window, out Rect rect);
[DllImport("user32.dll")]
private static extern IntPtr MonitorFromPoint(Point point, int flags);
[DllImport("user32.dll")]
private static extern IntPtr MonitorFromWindow(IntPtr window, int flags);
[DllImport("user32.dll")]
private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
[DllImport("user32.dll")]
private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
[DllImport("user32.dll")]
public static extern IntPtr RegisterPowerSettingNotification(IntPtr window, ref Guid setting, int flags);
[DllImport("user32.dll")]
public static extern bool UnregisterPowerSettingNotification(IntPtr registration);

private const int NearestMonitor = 2;
private const uint MoveOnly = 0x0001 | 0x0004 | 0x0010; // Preserve size, stacking order and activation.

// Use native screen coordinates for the cursor, window and monitor, including across DPI changes.
public static void Move(IntPtr window, Point previous, Point cursor)
{
    if (cursor.X != previous.X || cursor.Y != previous.Y)
    {
        IntPtr monitor = MonitorFromPoint(cursor, NearestMonitor);
        bool crossed = monitor != MonitorFromWindow(window, NearestMonitor);
        Place(window, monitor, cursor.X - previous.X, cursor.Y - previous.Y);
        if (crossed)
        {
            // The destination DPI may have changed the frame size during the move.
            Place(window, monitor, 0, 0);
        }
    }
}

// Recover the whole window after resizing or a change to the monitor's work area.
public static void KeepVisible(IntPtr window)
{
    Place(window, MonitorFromWindow(window, NearestMonitor), 0, 0);
}

// Clamp the requested movement to the monitor work area, keeping the actual window size.
private static void Place(IntPtr window, IntPtr monitor, int dx, int dy)
{
    Rect frame;
    MonitorInfo info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
    if (!GetWindowRect(window, out frame) || !GetMonitorInfo(monitor, ref info))
    {
        return;
    }

    Rect work = info.Work;
    int x = Math.Max(work.Left, Math.Min(frame.Left + dx, work.Right - (frame.Right - frame.Left)));
    int y = Math.Max(work.Top, Math.Min(frame.Top + dy, work.Bottom - (frame.Bottom - frame.Top)));
    if (x != frame.Left || y != frame.Top)
    {
        SetWindowPos(window, IntPtr.Zero, x, y, 0, 0, MoveOnly);
    }
}
'@
try { [void][CodeR.PetWindowPosition]::SetThreadDpiAwarenessContext([IntPtr](-4)) } catch [EntryPointNotFoundException] {}
Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
. (Join-Path $PSScriptRoot 'sprite.ps1')
. (Join-Path $PSScriptRoot 'motion.ps1')
. (Join-Path $PSScriptRoot 'face.ps1')
. (Join-Path $PSScriptRoot 'effects.ps1')
. (Join-Path $PSScriptRoot 'accessories.ps1')
. (Join-Path $PSScriptRoot 'menu.ps1')
$settingsPath = Join-Path $ConfigDirectory 'desktop-pet-settings.json'
$statePath = Join-Path $ConfigDirectory 'desktop-pet-state.json'
$windowPath = Join-Path $ConfigDirectory 'desktop-pet-window.json'
$powerSignalPath = Join-Path $ConfigDirectory 'desktop-pet-power.changed'
$encoding = New-Object Text.UTF8Encoding($false)

# Load a stable snapshot without holding a Windows sharing lock across atomic replacements.
function Read-Snapshot([string]$Path) {
    try {
        $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
        $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share)
        try {
            $reader = New-Object IO.StreamReader($stream, $encoding)
            return ($reader.ReadToEnd() | ConvertFrom-Json -ErrorAction Stop)
        } finally { $stream.Dispose() }
    } catch { return $null }
}

# Log one native window or effect error without including task or asset data.
function Write-PetError([string]$Message) {
    $logs = Join-Path $ConfigDirectory 'logs'
    New-Item -Path $logs -ItemType Directory -Force | Out-Null
    Add-Content -LiteralPath (Join-Path $logs 'desktop-pet.log') -Value ([DateTime]::UtcNow.ToString('o') + ' ' + $Message) -Encoding UTF8
}

# Read the network level already maintained by Windows without issuing a probe.
function Get-PetInternetStatus {
    try {
        $network = [Windows.Networking.Connectivity.NetworkInformation,Windows.Networking.Connectivity,ContentType=WindowsRuntime]
        $profile = $network::GetInternetConnectionProfile()
        return ($null -ne $profile -and $profile.GetNetworkConnectivityLevel().ToString() -eq 'InternetAccess')
    } catch {
        return $null
    }
}

# Sample on the existing window heartbeat. Now is Unix time in milliseconds.
function Update-PetNetwork([long]$Now) {
    if ($Now -lt $model.nextNetworkAt) { return $false }
    $model.nextNetworkAt = $Now + 30000
    $connected = Get-PetInternetStatus
    $model.networkMisses = if ($connected -eq $false) { [Math]::Min(2, $model.networkMisses + 1) } else { 0 }
    $offline = $model.networkMisses -ge 2
    $changed = $offline -ne $model.networkOffline
    $model.networkOffline = $offline
    return $changed
}

# Load the native window and the bundled 1254-pixel image.
function New-PetWindow {
    $markup = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'window.xaml') -Raw -Encoding UTF8
    $result = [Windows.Markup.XamlReader]::Parse($markup)
    $result.FindName('Sprite').Source = Read-PetBitmap (Join-Path $PSScriptRoot 'xiaoma.png')
    return $result
}

# Update the badge independently of the pose, including the active session count.
function Set-PetBadge([string]$Activity) {
    $message = if ($model.networkOffline) { '网络不可用' } elseif ($model.notice -eq 'memoryHigh') { '内存快满了' } else { $motions.$Activity.label }
    if (-not $model.networkOffline -and $Activity -eq 'working' -and $model.runningCount -gt 0) {
        $message += ' +' + $model.runningCount
    }
    $badge.Visibility = if ($message) { 'Visible' } else { 'Collapsed' }
    $label.Text = $message
    $body.ToolTip = if ($message) { $model.name + ' · ' + $message } else { $model.name }
}

# Compose the native presentation without mixing sprite assets, movement and light rendering.
function Set-PetMotion([string]$Activity) {
    $profile = $motions.$Activity
    $animate = -not $model.dragging -and [Windows.SystemParameters]::ClientAreaAnimation
    $rigged = -not $model.skin -and $model.motion -and $animate -and $null -ne $profile.arms
    if (-not $model.skin) {
        $sprite.Source = if ($rigged) { $bodySprite } else { $defaultSprite }
    }
    Set-PetPose $poseVisuals $model $profile
    Set-PetAccessories $accessories (-not $model.skin) ([bool]$profile.bedding)
    Set-PetArms $arms $profile $rigged $animate
    Set-PetFace $faceVisuals $expressions[$Activity] ($model.blink -and -not $model.skin) $model.dragging
    Set-PetGlow $lightVisuals $profile $model.glow $animate (-not $model.skin)
    Set-PetFire $fireVisuals $fireAsset $profile ($animate -and $model.motion -and -not $model.skin)
}

$accessoryAsset = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'accessories.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$lightPaths = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'lights.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$menuItems = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'menu.json') -Raw -Encoding UTF8 | ConvertFrom-Json

if ($VerifyAssets) {
    $preview = New-PetWindow
    [void](New-PetContextMenu $menuItems ($preview.FindName('Body')) {})
    [void](Read-PetFaces (Join-Path $PSScriptRoot 'faces.json'))
    foreach ($part in @('body', 'left-arm', 'right-arm')) {
        [void](Read-PetBitmap (Join-Path $PSScriptRoot ('xiaoma-' + $part + '.png')))
    }
    Set-PetGlowColor (Initialize-PetLights $preview $lightPaths) '#83C4FF'
    Initialize-PetFire ($preview.FindName('Fire')) (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'fire.json') -Raw -Encoding UTF8 | ConvertFrom-Json)
    Set-PetEnergyColor (Initialize-PetAccessories $preview $accessoryAsset) '#70839C'
    $bitmap = $preview.FindName('Sprite').Source
    Write-Output ('{0}x{1}' -f $bitmap.PixelWidth, $bitmap.PixelHeight)
    exit
}

$hash = [BitConverter]::ToString(([Security.Cryptography.SHA256]::Create()).ComputeHash(
    $encoding.GetBytes([IO.Path]::GetFullPath($ConfigDirectory).ToUpperInvariant()))).Replace('-', '')
$created = $false
$mutex = New-Object Threading.Mutex($true, ('Local\CodeR.DesktopPet.' + $hash), ([ref]$created))
if (-not $created) { $mutex.Dispose(); exit }

try {
    $settings = Read-Snapshot $settingsPath
    if (-not $settings.enabled) { exit }

    $motions = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'motions.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $fireAsset = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'fire.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $expressions = Read-PetFaces (Join-Path $PSScriptRoot 'faces.json')
    $window = New-PetWindow
    $accessories = Initialize-PetAccessories $window $accessoryAsset
    $body = $window.FindName('Body')
    $sprite = $window.FindName('Sprite')
    $defaultSprite = $sprite.Source
    $bodySprite = Read-PetBitmap (Join-Path $PSScriptRoot 'xiaoma-body.png')
    $arms = @{}
    foreach ($side in @('Left', 'Right')) {
        $arm = $window.FindName($side + 'ArmImage')
        $arm.Source = Read-PetBitmap (Join-Path $PSScriptRoot ('xiaoma-' + $side.ToLowerInvariant() + '-arm.png'))
        $arms[$side] = @{ Image = $arm; Angle = $window.FindName($side + 'ArmAngle') }
    }
    $face = $window.FindName('Face')
    $badge = $window.FindName('Badge')
    $label = $window.FindName('StatusLabel')
    $poseVisuals = @{
        Body = $body; Lift = $window.FindName('Lift'); Tilt = $window.FindName('Tilt')
        Water = $window.FindName('Water'); WaterFlow = $window.FindName('WaterFlow')
    }
    $faceVisuals = @{
        EyeScale = $window.FindName('EyeScale'); Eyes = $window.FindName('EyePath')
        Mouth = $window.FindName('MouthPath')
    }
    $lightVisuals = Initialize-PetLights $window $lightPaths
    $fireVisuals = @{ Fire = $window.FindName('Fire'); FireScale = $window.FindName('FireScale') }
    Initialize-PetFire $fireVisuals.Fire $fireAsset
    $model = @{
        scale = ''; color = ''; glowColor = ''; opacity = 0; skin = ''; frameKey = ''; frames = $null
        at = 0; activity = ''; pose = ''; cue = 0; notice = ''; runningCount = 0; moved = $false; dragging = $false; revision = ''
        menuAction = $null; menuError = ''; menuErrorUntil = 0
        stretchUntil = 0
        nextNetworkAt = 0; networkMisses = 0; networkOffline = $false
        glow = $true; blink = $true; motion = $true; name = ''; energyColor = ''; charging = $false; effectsChanged = $false
    }
    $drag = @{ handle = [IntPtr]::Zero; cursor = $null; origin = $null; doubleClick = $false; previousClick = $false }
    $interop = New-Object Windows.Interop.WindowInteropHelper($window)
    $powerRegistrations = [Collections.Generic.List[IntPtr]]::new()
    $timer = New-Object Windows.Threading.DispatcherTimer
    $timer.Interval = [TimeSpan]::FromMilliseconds(250)

    # Apply user preferences and write a heartbeat only after the native window is visible.
    function Update-PetWindow {
        $settings = Read-Snapshot $settingsPath
        if ($null -eq $settings) { return }
        if ($settings.enabled -ne $true) { $window.Close(); return }
        $scale = [string]$settings.scale
        if ($scale -notin @('75', '100', '125', '150')) { $scale = '100' }
        $color = [string]$settings.color
        if ($color -notmatch '^#[0-9A-Fa-f]{6}$') { $color = '#7CF5CA' }
        $glowColor = [string]$settings.glowColor
        if ($glowColor -notmatch '^#[0-9A-Fa-f]{6}$') { $glowColor = '#83C4FF' }
        $opacity = [int]$settings.opacity
        if ($opacity -lt 35 -or $opacity -gt 100 -or $opacity % 5 -ne 0) { $opacity = 100 }
        $revision = [string]$settings.revision
        $petName = if ($settings.name) { [string]$settings.name } else { '小码' }
        $update = $model.revision -ne $revision
        $effectsChanged = $model.glow -ne ($settings.glowEnabled -ne $false) -or
            $model.blink -ne ($settings.blinkEnabled -ne $false) -or $model.motion -ne ($settings.motionEnabled -ne $false)
        $model.glow = $settings.glowEnabled -ne $false
        $model.blink = $settings.blinkEnabled -ne $false
        $model.motion = $settings.motionEnabled -ne $false
        $window.Topmost = $settings.layer -ne 'normal'
        $renamed = $model.name -cne $petName
        if ($renamed) {
            $window.Title = 'CodeR · ' + $petName
            [Windows.Automation.AutomationProperties]::SetName($sprite, $petName)
            $model.name = $petName
            $effectsChanged = $true
        }
        if ($model.scale -ne $scale) {
            $ratio = [int]$scale / 100
            $window.Width = 136 * $ratio
            $window.Height = 152 * $ratio
            if (-not $model.moved) {
                $area = [Windows.SystemParameters]::WorkArea
                $window.Left = $area.Right - $window.Width - 18
                $window.Top = $area.Bottom - $window.Height - 13
            }
            if ($window.IsVisible) { $window.UpdateLayout() }
            $model.scale = $scale
            $update = $true
        }
        if ($window.IsVisible -and -not $model.dragging) {
            [CodeR.PetWindowPosition]::KeepVisible($interop.Handle)
        }
        if ($model.color -ne $color) {
            $accent = [Windows.Media.ColorConverter]::ConvertFromString($color)
            $brush = New-Object Windows.Media.SolidColorBrush($accent)
            $brush.Freeze()
            $faceVisuals.Eyes.Stroke = $brush
            $faceVisuals.Mouth.Stroke = $brush
            $model.color = $color
            $effectsChanged = $true
            $update = $true
        }
        if ($model.glowColor -ne $glowColor) {
            Set-PetGlowColor $lightVisuals $glowColor
            $model.glowColor = $glowColor
            $update = $true
        }
        if ($model.opacity -ne $opacity) {
            $window.Opacity = $opacity / 100
            $model.opacity = $opacity
            $update = $true
        }
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $networkChanged = Update-PetNetwork $now
        $runtime = Read-Snapshot $statePath
        if ($model.menuAction -and $runtime.menuResult.id -eq $model.menuAction.id) {
            if ($runtime.menuResult.ok -eq $false) {
                $model.menuError = '操作失败，请重试'
                $model.menuErrorUntil = $now + 2800
            }
            $model.menuAction = $null
        }
        if ($model.menuError -and $model.menuErrorUntil -le $now) {
            $model.menuError = ''
            Set-PetBadge $model.activity
        }
        $state = 'offline'
        $cue = 0
        $notice = ''
        $runningCount = 0
        $energyColor = '#70839C'
        $charging = $false
        if ($runtime -and [Math]::Abs($now - $runtime.at) -lt 5500 -and
            $runtime.activity -ne 'stretch' -and $motions.PSObject.Properties.Name -contains $runtime.activity) {
            $state = $runtime.activity
            $cue = [int]$runtime.cue
            $notice = [string]$runtime.notice
            $runningCount = [Math]::Max(0, [int]$runtime.runningCount)
            if ($runtime.energyColor -match '^#[0-9A-Fa-f]{6}$') { $energyColor = $runtime.energyColor }
            $charging = $runtime.charging -is [bool] -and $runtime.charging
        }
        if ($model.energyColor -ne $energyColor) {
            Set-PetEnergyColor $accessories $energyColor
            $model.energyColor = $energyColor
        }
        $skin = if ($settings.skin -cmatch '^[0-9a-f]{32}$') { $settings.skin } else { '' }
        $showCharging = $charging -and -not $skin
        if ($model.charging -ne $showCharging) {
            Set-PetCharging $accessories $showCharging
            $model.charging = $showCharging
        }
        $skinChanged = $model.skin -ne $skin
        $model.effectsChanged = $model.effectsChanged -or $effectsChanged
        if (-not $model.dragging -and ($skinChanged -or $model.activity -ne $state -or $model.effectsChanged)) {
            try {
                $track = Read-PetTrack $ConfigDirectory $skin $state $model.frameKey ($model.motion -and [Windows.SystemParameters]::ClientAreaAnimation) $defaultSprite
                if ($track) {
                    $sprite.BeginAnimation([Windows.Controls.Image]::SourceProperty, $null)
                    $sprite.Source = $track.First
                    $face.Visibility = if ($skin) { 'Collapsed' } else { 'Visible' }
                    $model.frames = $track.Animation
                    $model.frameKey = $track.Key
                    if ($track.Animation) {
                        $sprite.BeginAnimation([Windows.Controls.Image]::SourceProperty, $track.Animation)
                    }
                }
                $model.skin = $skin
                $update = $true
            } catch {
                if (-not $window.IsVisible) { throw }
                return
            }
        }
        if ($model.activity -ne $state -or $model.notice -ne $notice -or $model.runningCount -ne $runningCount -or $renamed -or $networkChanged) {
            $model.notice = $notice
            $model.runningCount = $runningCount
            Set-PetBadge $state
        }
        $pose = if ($now -lt $model.stretchUntil -and $model.motion -and [Windows.SystemParameters]::ClientAreaAnimation) { 'stretch' } else { $state }
        if (-not $model.dragging -and ($model.pose -ne $pose -or
            ($pose -ne 'stretch' -and $model.cue -ne $cue) -or $model.effectsChanged -or $skinChanged)) {
            Set-PetMotion $pose
            if ($pose -eq 'stretch' -and $model.pose -ne 'stretch') {
                $model.stretchUntil = $now + [long]($motions.stretch.seconds * 1000)
                if ($model.menuAction.action -eq 'workspace') {
                    $model.menuAction.stretchUntil = $model.stretchUntil
                }
            }
            $model.pose = $pose
            $model.cue = $cue
            $model.effectsChanged = $false
        }
        if (-not $model.dragging) {
            $model.activity = $state
        }
        if ($model.menuError) {
            $label.Text = $model.menuError
            $badge.Visibility = 'Visible'
        }
        if ($window.IsVisible -and ($update -or ($now - $model.at -ge 2000))) {
            $temporary = $windowPath + '.next'
            $record = @{ revision = $revision; at = $now; menuAction = $model.menuAction } | ConvertTo-Json -Compress
            [IO.File]::WriteAllText($temporary, $record, $encoding)
            try {
                if ([IO.File]::Exists($windowPath)) { [IO.File]::Replace($temporary, $windowPath, [NullString]::Value) }
                else { [IO.File]::Move($temporary, $windowPath) }
            } catch [IO.IOException] { return }
            $model.at = $now
            $model.revision = $revision
        }
    }

    # Send an action through the shared window channel and start the local opening pose once.
    $requestPetAction = {
        param([string]$action)
        $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        if ($action -eq 'workspace') {
            if ($now -lt $model.stretchUntil -or
                ($model.menuAction.action -eq 'workspace' -and $now - $model.menuAction.at -lt 6500)) { return }
            $model.stretchUntil = $now + [long]($motions.stretch.seconds * 1000)
        }
        $model.menuAction = @{ id = [Guid]::NewGuid().ToString('N'); action = $action; at = $now }
        $model.at = 0
    }.GetNewClosure()
    $menu = New-PetContextMenu $menuItems $body $requestPetAction
    $body.Add_MouseRightButtonUp({
        param($sender, $eventArgs)
        if ($null -ne $drag.cursor) { return }
        $eventArgs.Handled = $true
        $config = Read-Snapshot $settingsPath
        $snapshot = Read-Snapshot $statePath
        $count = if ($snapshot -and [Math]::Abs([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - $snapshot.at) -lt 5500) {
            [int]$snapshot.pendingCount
        } else { 0 }
        Show-PetContextMenu $menu $count ($config.layer -ne 'normal')
    })

    $body.Add_MouseLeftButtonDown({
        param($sender, $eventArgs)
        $doubleClick = $eventArgs.ClickCount -eq 2 -and $drag.previousClick
        $drag.previousClick = $false
        $cursor = [CodeR.PetWindowPosition+Point]::new()
        if ($null -eq $drag.cursor -and [CodeR.PetWindowPosition]::GetCursorPos([ref]$cursor) -and $body.CaptureMouse()) {
            $eventArgs.Handled = $true
            $drag.handle = $interop.Handle
            $drag.cursor = $cursor
            $drag.origin = $eventArgs.GetPosition($window)
            $drag.doubleClick = $doubleClick
        }
    })
    $body.Add_MouseMove({
        param($sender, $eventArgs)
        if ($null -eq $drag.cursor) { return }
        if ($eventArgs.LeftButton -ne [Windows.Input.MouseButtonState]::Pressed) {
            $body.ReleaseMouseCapture()
            return
        }
        if (-not $model.dragging) {
            $position = $eventArgs.GetPosition($window)
            if ([Math]::Abs($position.X - $drag.origin.X) -lt [Windows.SystemParameters]::MinimumHorizontalDragDistance -and
                [Math]::Abs($position.Y - $drag.origin.Y) -lt [Windows.SystemParameters]::MinimumVerticalDragDistance) { return }
            $model.moved = $true
            $model.dragging = $true
            $model.stretchUntil = 0
            Set-PetMotion $model.activity
            if ($model.frames) {
                $current = $sprite.Source
                $sprite.BeginAnimation([Windows.Controls.Image]::SourceProperty, $null)
                $sprite.Source = $current
            }
        }
        $cursor = [CodeR.PetWindowPosition+Point]::new()
        if ([CodeR.PetWindowPosition]::GetCursorPos([ref]$cursor)) {
            $previous = $drag.cursor
            # Consume outward movement at the edge so the first inward movement is effective.
            $drag.cursor = $cursor
            [CodeR.PetWindowPosition]::Move($drag.handle, $previous, $cursor)
        }
    })
    $body.Add_MouseLeftButtonUp({
        param($sender, $eventArgs)
        if ($null -eq $drag.cursor) { return }
        $eventArgs.Handled = $true
        $open = -not $model.dragging -and $drag.doubleClick
        $drag.previousClick = -not $model.dragging -and -not $open
        $body.ReleaseMouseCapture()
        if ($open) { & $requestPetAction 'workspace' }
    })
    $body.Add_LostMouseCapture({
        $drag.cursor = $null
        if ($model.dragging) {
            $model.dragging = $false
            [CodeR.PetWindowPosition]::KeepVisible($drag.handle)
            Set-PetMotion $model.activity
            $model.pose = $model.activity
            if ($model.frames) {
                $sprite.BeginAnimation([Windows.Controls.Image]::SourceProperty, $model.frames)
            }
        }
    })
    $window.Add_SourceInitialized({
        $source = [Windows.Interop.HwndSource]::FromHwnd($interop.Handle)
        $source.AddHook([Windows.Interop.HwndSourceHook]{
            param($hwnd, $message, $wParam, $lParam, [ref]$handled)
            # Ask the agent's existing sampler to refresh on power or battery percentage changes.
            if ($message -eq 0x218 -and $wParam.ToInt64() -in @(10, 18, 32787)) {
                try { [IO.File]::WriteAllText($powerSignalPath, [DateTime]::UtcNow.Ticks.ToString(), $encoding) }
                catch [IO.IOException] { Write-PetError $_.Exception.Message }
            }
            return [IntPtr]::Zero
        })
        foreach ($setting in @('5D3E9A59-E9D5-4B00-A6BD-FF34FF516548', 'A7AD8041-B45A-4CAE-87A3-EECBB468A9E1')) {
            $guid = [Guid]$setting
            $registration = [CodeR.PetWindowPosition]::RegisterPowerSettingNotification($interop.Handle, [ref]$guid, 0)
            if ($registration -ne [IntPtr]::Zero) { $powerRegistrations.Add($registration) }
        }
    })
    $timer.Add_Tick({ Update-PetWindow })
    $window.Add_ContentRendered({ $timer.Start() })
    $window.Add_Closed({
        $timer.Stop()
        $menu.Popup.IsOpen = $false
        foreach ($registration in $powerRegistrations) {
            [void][CodeR.PetWindowPosition]::UnregisterPowerSettingNotification($registration)
        }
    })
    Update-PetWindow
    [void]$window.ShowDialog()
} catch {
    Write-PetError $_.Exception.Message
    throw
} finally {
    [IO.File]::Delete($windowPath)
    $mutex.ReleaseMutex()
    $mutex.Dispose()
}
