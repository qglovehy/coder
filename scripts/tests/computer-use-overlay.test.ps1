$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '..\computer-use-overlay.ps1'
& ([scriptblock]::Create([IO.File]::ReadAllText($source, [Text.Encoding]::UTF8)))
$temporary = Join-Path ([IO.Path]::GetTempPath()) ('coder-indicator-test-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temporary | Out-Null

# Assert real native painting and cancellation without installing a hook or sending input.
function Assert-Indicator([bool]$Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

try {
    $preview = Join-Path $PSScriptRoot '..\..\.cache\computer-use-preview'
    New-Item -ItemType Directory -Path $preview -Force | Out-Null
    foreach ($width in @(1280, 320)) {
        $bitmap = [CodeR.ComputerUseIndicator]::Preview($width, 720)
        try {
            $middle = $bitmap.GetPixel([int]($width / 2), 360)
            $edge = $bitmap.GetPixel(0, 360)
            Assert-Indicator ($middle.R -eq 37 -and $middle.G -eq 40 -and $middle.B -eq 47) 'The overlay must leave the work surface unobscured.'
            Assert-Indicator ($edge.B -gt $middle.B -and $edge.B -gt $edge.R) 'Screen edge must have a visible blue glow.'
            foreach ($x in @(0, 4, 12, ($width - 1), ($width - 5), ($width - 13))) {
                Assert-Indicator ($bitmap.GetPixel($x, 27).ToArgb() -eq $bitmap.GetPixel($x, 28).ToArgb()) 'Top corners must join the side glow without a brightness seam.'
                Assert-Indicator ($bitmap.GetPixel($x, 691).ToArgb() -eq $bitmap.GetPixel($x, 692).ToArgb()) 'Bottom corners must join the side glow without a brightness seam.'
            }
            $bright = 0
            for ($y = 40; $y -lt 100; $y++) {
                for ($x = [int]($width / 2 - [Math]::Min(330, $width / 2 - 16)); $x -lt [int]($width / 2 + [Math]::Min(330, $width / 2 - 16)); $x++) {
                    $pixel = $bitmap.GetPixel($x, $y)
                    if ($pixel.R -gt 200 -and $pixel.G -gt 200 -and $pixel.B -gt 200) { $bright++ }
                }
            }
            Assert-Indicator ($bright -gt 60) 'Banner text and the Esc hint must be readable at narrow and wide sizes.'
            $bannerWidth = [Math]::Min(356, $width - 32)
            $bannerLeft = [int](($width - $bannerWidth) / 2)
            $keyBackground = $bitmap.GetPixel($bannerLeft + $bannerWidth - 88, 48)
            $stopBackground = $bitmap.GetPixel($bannerLeft + $bannerWidth - 95, 52)
            Assert-Indicator ($keyBackground.B -gt $stopBackground.B -and $keyBackground.R -lt 100) 'The dark Esc keycap must remain distinct within the stop control.'
            $belowBanner = $bitmap.GetPixel([int]($width / 2), 86)
            Assert-Indicator ($belowBanner.ToArgb() -eq $middle.ToArgb()) 'The compact banner must not extend below its 64px height.'
            $bitmap.Save((Join-Path $preview ('indicator-' + $width + '.png')), [Drawing.Imaging.ImageFormat]::Png)
        } finally { $bitmap.Dispose() }
    }
    Assert-Indicator ([CodeR.ComputerUseIndicator]::Title -eq 'AI 正在操作电脑') 'Use the concise operation status.'
    Assert-Indicator ([CodeR.ComputerUseIndicator]::Notice -eq 'AI 可能出错，请留意屏幕') 'Keep a concise risk reminder.'

    $flags = [Reflection.BindingFlags]'Instance,NonPublic,Public'
    $static = [Reflection.BindingFlags]'Static,NonPublic'
    $type = [CodeR.ComputerUseIndicator]
    $stopFile = Join-Path $temporary 'computer-use.cancelled'
    $prepare = $type.GetMethod('PrepareControl', $static)

    # Ordinary calls and redundant resume requests must not show a confirmation or create a stop marker.
    foreach ($resume in @($false, $true)) {
        $prepare.Invoke($null, @($stopFile.PSObject.BaseObject, $resume.PSObject.BaseObject))
        Assert-Indicator (-not (Test-Path -LiteralPath $stopFile)) 'Starting without a stop state must remain ready for direct operation.'
    }

    [IO.File]::WriteAllText($stopFile, 'existing-stop')
    $blocked = $false
    try { $prepare.Invoke($null, @($stopFile.PSObject.BaseObject, $false)) } catch {
        $blocked = $_.Exception.GetBaseException() -is [OperationCanceledException]
    }
    Assert-Indicator $blocked 'A stopped task must reject ordinary actions until an explicit resume request.'
    Assert-Indicator ([IO.File]::ReadAllText($stopFile) -eq 'existing-stop') 'Rejecting a stopped task must preserve its original marker.'
    $prepare.Invoke($null, @($stopFile.PSObject.BaseObject, $true))
    Assert-Indicator (-not (Test-Path -LiteralPath $stopFile)) 'An explicit resume must clear the stop state without another application dialog.'

    # Exercise the real startup wait without creating desktop windows or installing a keyboard hook.
    $ready = $type.GetField('ready', $static).GetValue($null)
    $ready.Reset() | Out-Null
    $timedOut = $false
    try { $type.GetMethod('WaitForStartup', $static).Invoke($null, @(0)) } catch {
        $timedOut = $_.Exception.GetBaseException() -is [TimeoutException]
    }
    Assert-Indicator $timedOut 'Startup timeouts must not be classified as a user cancellation.'
    Assert-Indicator (-not (Test-Path -LiteralPath $stopFile)) 'Startup timeouts must not create a persistent cancellation marker.'

    $context = [Runtime.Serialization.FormatterServices]::GetUninitializedObject($type)
    $type.GetField('stopFile', $flags).SetValue($context, $stopFile)
    $type.GetField('current', $static).SetValue($null, $context)
    $keyData = [Runtime.InteropServices.Marshal]::AllocHGlobal(32)
    try {
        [Runtime.InteropServices.Marshal]::WriteInt32($keyData, 0, 27)
        [Runtime.InteropServices.Marshal]::WriteInt32($keyData, 8, 0x10)
        $filter = $type.GetMethod('FilterKey', $flags)
        $filter.Invoke($context, @(0, [IntPtr]0x100, $keyData)) | Out-Null
        Assert-Indicator ($type.GetField('cancelled', $flags).GetValue($context) -eq 0) 'An injected Escape must not impersonate a local cancellation.'
        [Runtime.InteropServices.Marshal]::WriteInt32($keyData, 8, 0)
        Assert-Indicator ($filter.Invoke($context, @(0, [IntPtr]0x100, $keyData)) -eq [IntPtr]1) 'Physical Escape must be consumed as an immediate stop.'
        $cancelled = $false
        try { [CodeR.ComputerUseIndicator]::Check() } catch { $cancelled = $_.Exception.InnerException -is [OperationCanceledException] }
        Assert-Indicator ($cancelled -and (Test-Path -LiteralPath $stopFile)) 'Esc must persist a stop marker before returning cancellation.'
    } finally {
        $type.GetField('current', $static).SetValue($null, $null)
        [Runtime.InteropServices.Marshal]::FreeHGlobal($keyData)
    }

    $layerType = $type.GetNestedType('Layer', [Reflection.BindingFlags]::NonPublic)

    # Real moving frames must retain a transparent work surface, continuous strip joins and a steady banner.
    foreach ($width in @(1280, 320)) {
        $first = [CodeR.ComputerUseIndicator]::PreviewFrame($width, 720, 0.65, 0)
        $next = [CodeR.ComputerUseIndicator]::PreviewFrame($width, 720, 0.65, 0.25)
        $alternate = [CodeR.ComputerUseIndicator]::PreviewFrame($width, 720, 0.03, 0)
        try {
            Assert-Indicator ($first.GetPixel([int]($width / 2), 360).ToArgb() -eq [Drawing.Color]::FromArgb(37, 40, 47).ToArgb()) 'Flow must leave the center fully unobscured.'
            $changed = 0
            for ($x = 0; $x -lt $width; $x += 16) {
                if ($first.GetPixel($x, 719).ToArgb() -ne $next.GetPixel($x, 719).ToArgb()) { $changed++ }
            }
            Assert-Indicator ($changed -gt 5) 'The bright color field must move along the edge between frames.'
            Assert-Indicator ($first.GetPixel(0, 360).ToArgb() -ne $alternate.GetPixel(0, 360).ToArgb()) 'A new task palette must visibly change the edge color.'
            Assert-Indicator ($first.GetPixel([int]($width / 2), 60).ToArgb() -eq $next.GetPixel([int]($width / 2), 60).ToArgb()) 'The title and stop banner must not animate or pulse.'
            foreach ($image in @($first, $next, $alternate)) {
                foreach ($x in @(0, 4, 12, ($width - 1), ($width - 5), ($width - 13))) {
                    foreach ($join in @(@(27, 28), @(691, 692))) {
                        $before = $image.GetPixel($x, $join[0])
                        $after = $image.GetPixel($x, $join[1])
                        foreach ($channel in @('R', 'G', 'B')) {
                            Assert-Indicator ([Math]::Abs([int]$before.$channel - [int]$after.$channel) -le 3) 'A moving gradient must remain continuous across top, side and bottom strip joins.'
                        }
                    }
                }
            }
            $first.Save((Join-Path $preview ('flow-' + $width + '-first.png')), [Drawing.Imaging.ImageFormat]::Png)
            $next.Save((Join-Path $preview ('flow-' + $width + '-next.png')), [Drawing.Imaging.ImageFormat]::Png)
            $alternate.Save((Join-Path $preview ('flow-' + $width + '-alternate.png')), [Drawing.Imaging.ImageFormat]::Png)
        } finally { $first.Dispose(); $next.Dispose(); $alternate.Dispose() }
    }
    $hues = New-Object 'Collections.Generic.HashSet[double]'
    foreach ($index in 1..32) {
        $hue = [double]$type.GetMethod('NewHue', $static).Invoke($null, @())
        Assert-Indicator ($hue -ge 0 -and $hue -le 1) 'Task palette hue must be within the color wheel.'
        $hues.Add($hue) | Out-Null
    }
    Assert-Indicator ($hues.Count -gt 20) 'New indicator instances must not reuse a fixed or time-seeded palette.'

    # Exercise real window Z-order with hidden windows: no pointer input or focus changes are needed.
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class IndicatorOrderProbe {
    [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr parent);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint kind);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr FindWindow(string kind, string title);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    public static bool Above(IntPtr first, IntPtr second) {
        for (IntPtr item = GetTopWindow(IntPtr.Zero); item != IntPtr.Zero; item = GetWindow(item, 2)) {
            if (item == first) { return true; }
            if (item == second) { return false; }
        }
        return false;
    }
}
'@
    $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
    $bottom = New-Object Drawing.Rectangle($screen.Left, ($screen.Bottom - 28), $screen.Width, 28)
    $edgeLayer = [Activator]::CreateInstance($layerType, $flags, $null, @($bottom.PSObject.BaseObject, 1, $null), $null)
    $competitor = New-Object Windows.Forms.Form
    $competitor.ShowInTaskbar = $false
    $foreground = [IndicatorOrderProbe]::GetForegroundWindow()
    try {
        $animationType = $type.GetNestedType('GlowAnimation', [Reflection.BindingFlags]::NonPublic)
        $animation = [Activator]::CreateInstance($animationType, $flags, $null, @($screen.Size.PSObject.BaseObject, [double]0.65), $null)
        $layerType.GetMethod('ConfigureGlow', $flags).Invoke($edgeLayer, @(1, $animation)) | Out-Null
        $update = $layerType.GetMethod('Update', $flags, $null, [type[]]@([byte]), $null)
        $update.Invoke($edgeLayer, @([byte]238)) | Out-Null
        $surface = $layerType.GetField('surface', $flags).GetValue($edgeLayer)
        $pixelPointer = $layerType.GetField('pixels', $flags).GetValue($edgeLayer)
        $sample = (27 * $screen.Width + [int]($screen.Width / 3)) * 4
        $firstPixel = [Runtime.InteropServices.Marshal]::ReadInt32($pixelPointer, $sample)
        Assert-Indicator ($surface -ne [IntPtr]::Zero) 'The layered surface must allocate one persistent native bitmap.'
        foreach ($frame in 1..24) {
            $animationType.GetMethod('Update', $flags).Invoke($animation, @([double]($frame / 48.0))) | Out-Null
            Assert-Indicator ([IndicatorOrderProbe]::SetWindowPos($competitor.Handle, [IntPtr](-1), 0, 0, 0, 0, 0x0213)) 'The competing topmost layer must be created successfully.'
            Assert-Indicator ([IndicatorOrderProbe]::Above($competitor.Handle, $edgeLayer.Handle)) 'The test must reproduce a shell-like window raising above the indicator.'
            $update.Invoke($edgeLayer, @([byte]238)) | Out-Null
            Assert-Indicator ([IndicatorOrderProbe]::Above($edgeLayer.Handle, $competitor.Handle)) 'Every update must restore the indicator above a newly raised topmost window.'
            Assert-Indicator ($layerType.GetField('surface', $flags).GetValue($edgeLayer) -eq $surface) 'Animation must reuse its native DIB rather than allocate one bitmap per frame.'
        }
        Assert-Indicator ([Runtime.InteropServices.Marshal]::ReadInt32($pixelPointer, $sample) -ne $firstPixel) 'The retained native surface must receive the moving glow pixels.'
        $taskbar = [IndicatorOrderProbe]::FindWindow('Shell_TrayWnd', $null)
        if ($taskbar -ne [IntPtr]::Zero) {
            Assert-Indicator ([IndicatorOrderProbe]::Above($edgeLayer.Handle, $taskbar)) 'The indicator must be above the real Windows taskbar.'
        }
        Assert-Indicator ([IndicatorOrderProbe]::GetForegroundWindow() -eq $foreground) 'Raising the indicator must not steal focus.'
    } finally {
        $edgeLayer.Dispose()
        $competitor.Dispose()
    }
    Assert-Indicator ($layerType.GetField('surface', $flags).GetValue($edgeLayer) -eq [IntPtr]::Zero) 'Closing the layer must release its retained native bitmap.'

    $bounds = New-Object Drawing.Rectangle(-320, 0, 320, 14)
    $layer = [Activator]::CreateInstance($layerType, $flags, $null, @($bounds.PSObject.BaseObject, 0, $null), $null)
    try {
        $parameters = $layerType.GetProperty('CreateParams', $flags).GetValue($layer)
        Assert-Indicator (($parameters.ExStyle -band 0x080800A0) -eq 0x080800A0) 'The UI must be layered, passive, hidden from taskbar and click-through.'
        Assert-Indicator ($layer.Bounds -eq $bounds) 'Negative-coordinate displays and thin edge bounds must be preserved.'
    } finally { $layer.Dispose() }

    # The stop region receives local clicks without activating the target application or blocking other points.
    $clickContext = [Runtime.Serialization.FormatterServices]::GetUninitializedObject($type)
    $type.GetField('stopFile', $flags).SetValue($clickContext, $stopFile)
    $type.GetField('current', $static).SetValue($null, $clickContext)
    Remove-Item -LiteralPath $stopFile -Force
    $requestStop = [Delegate]::CreateDelegate([Action], $clickContext, $type.GetMethod('RequestStop', $flags))
    $bannerBounds = New-Object Drawing.Rectangle(-640, 20, 416, 64)
    $banner = [Activator]::CreateInstance($layerType, $flags, $null, @($bannerBounds.PSObject.BaseObject, 4, $requestStop), $null)
    try {
        $parameters = $layerType.GetProperty('CreateParams', $flags).GetValue($banner)
        Assert-Indicator (($parameters.ExStyle -band 0x08080080) -eq 0x08080080) 'The stop button must remain layered, nonactivating and hidden from the taskbar.'
        Assert-Indicator (($parameters.ExStyle -band 0x20) -eq 0) 'The banner must allow hit testing for its stop button.'
        Assert-Indicator ($banner.Cursor -eq [Windows.Forms.Cursors]::Hand) 'The clickable stop region must show a hand cursor.'
        $windowProc = $layerType.GetMethod('WndProc', $flags)
        foreach ($hit in @(@(320, 32, 1), @(370, 32, 1), @(16, 32, -1), @(304, 4, -1), @(415, 63, -1))) {
            $screenPoint = $banner.PointToScreen((New-Object Drawing.Point($hit[0], $hit[1])))
            $position = ([int64]($screenPoint.Y -band 0xffff) -shl 16) -bor ([int64]($screenPoint.X -band 0xffff))
            $message = [Windows.Forms.Message]::Create($banner.Handle, 0x84, [IntPtr]::Zero, [IntPtr]$position)
            $arguments = @($message)
            $windowProc.Invoke($banner, $arguments)
            Assert-Indicator ($arguments[0].Result.ToInt32() -eq $hit[2]) 'Only the Esc/stop area must accept mouse input, including on negative-coordinate displays.'
        }
        $arguments = @([Windows.Forms.Message]::Create($banner.Handle, 0x21, [IntPtr]::Zero, [IntPtr]::Zero))
        $windowProc.Invoke($banner, $arguments)
        Assert-Indicator ($arguments[0].Result.ToInt32() -eq 3) 'Clicking stop must not activate the indicator.'
        $mouseUp = $layerType.GetMethod('OnMouseUp', $flags)
        foreach ($click in @(@([Windows.Forms.MouseButtons]::Left, 16, 32), @([Windows.Forms.MouseButtons]::Right, 320, 32))) {
            $event = New-Object Windows.Forms.MouseEventArgs($click[0], 1, $click[1], $click[2], 0)
            $mouseUp.Invoke($banner, @($event.PSObject.BaseObject))
            Assert-Indicator ($type.GetField('cancelled', $flags).GetValue($clickContext) -eq 0) 'Clicks outside stop and right clicks must not cancel computer use.'
        }
        $event = New-Object Windows.Forms.MouseEventArgs([Windows.Forms.MouseButtons]::Left, 1, 320, 32, 0)
        $mouseUp.Invoke($banner, @($event.PSObject.BaseObject))
        $clickStopped = $false
        try { [CodeR.ComputerUseIndicator]::Check() } catch {
            $reason = $_.Exception.GetBaseException()
            $clickStopped = $reason -is [OperationCanceledException]
            Assert-Indicator (-not $reason.Message.Contains('已按 Esc')) 'Mouse cancellation must not be attributed to a keyboard press.'
        }
        Assert-Indicator ($clickStopped -and (Test-Path -LiteralPath $stopFile)) 'Clicking stop must persist cancellation for subsequent action workers.'
    } finally {
        $banner.Dispose()
        $type.GetField('current', $static).SetValue($null, $null)
    }

    # One task-owned UI must guard input in the separate one-shot action workers.
    $lease = Join-Path $temporary 'task-indicator'
    [IO.File]::WriteAllText($lease, 'active')
    [IO.File]::WriteAllText($lease + '.ready', 'excluded')
    Remove-Item -LiteralPath $stopFile -Force
    [CodeR.ComputerUseIndicator]::UseExternal($stopFile, $lease)
    [CodeR.ComputerUseIndicator]::BeforeCapture()
    Assert-Indicator (-not [IO.File]::Exists($lease + '.hide')) 'Modern Windows must exclude the persistent UI without hiding it between screenshots.'
    [IO.File]::WriteAllText($stopFile, 'cancelled')
    $stopped = $false
    try { [CodeR.ComputerUseIndicator]::Check() } catch { $stopped = $_.Exception.InnerException -is [OperationCanceledException] }
    Assert-Indicator $stopped 'Physical Esc between actions must also stop the next worker.'
    Remove-Item -LiteralPath $stopFile -Force
    Remove-Item -LiteralPath $lease -Force
    $ended = $false
    try { [CodeR.ComputerUseIndicator]::Check() } catch { $ended = $_.Exception.InnerException -is [InvalidOperationException] }
    Assert-Indicator $ended 'An ended task must reject further input from its worker.'
    Write-Host 'PASS: moving/randomized glow, seamless corners, stable banner, native taskbar Z-order recovery without focus changes, persistent surface cleanup, capture exclusion and mouse/physical-Esc cancellation.'
} finally {
    $resolved = [IO.Path]::GetFullPath($temporary)
    $tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    if (-not $resolved.StartsWith($tempRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe cleanup path.' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
