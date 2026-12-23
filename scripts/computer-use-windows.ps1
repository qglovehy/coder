param([string]$PipeName)

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = New-Object Text.UTF8Encoding($false)
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

# Boot agents use S4U in Session 0; only the desktop worker enters the logged-in session.
if (-not $PipeName -and (Get-Process -Id $PID).SessionId -eq 0) {
    & (Join-Path $PSScriptRoot 'computer-use-session.ps1')
    exit
}

$mutex = $null
$locked = $false
$pipe = $null
$reader = $null
$writer = $null
$result = $null

try {
    if ($PipeName) {
        if ($PipeName -notmatch '^CodeRComputer-[a-f0-9]{32}$') { throw 'Invalid desktop pipe name' }
        $pipe = New-Object IO.Pipes.NamedPipeClientStream('.', $PipeName, [IO.Pipes.PipeDirection]::InOut)
        $pipe.Connect(10000)
        $reader = New-Object IO.StreamReader($pipe, (New-Object Text.UTF8Encoding($false)))
        $writer = New-Object IO.StreamWriter($pipe, (New-Object Text.UTF8Encoding($false)))
        $writer.AutoFlush = $true
        $action = $reader.ReadLine() | ConvertFrom-Json
    } else {
        $action = [Console]::In.ReadLine() | ConvertFrom-Json
    }

    $mutex = New-Object Threading.Mutex($false, 'Local\CodeRComputerUse')
    try { $locked = if ($action._control.indicatorOnly) { $false } else { $mutex.WaitOne(15000) } }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked -and -not $action._control.indicatorOnly) { throw 'Desktop is busy with another action; inspect screen before retrying' }
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -AssemblyName System.Drawing
    & ([scriptblock]::Create([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'computer-use-overlay.ps1'), [Text.Encoding]::UTF8)))
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CoderDesktop {
    public static bool DesktopAccessible;
    public static string ErrorCode;
    public static Type IndicatorType;
    // A local Esc must cancel both capture and input; releases still bypass the guard.
    public static void CheckIndicator() {
        if (IndicatorType == null) { return; }
        try { IndicatorType.GetMethod("Check").Invoke(null, null); }
        catch (System.Reflection.TargetInvocationException error) {
            ErrorCode = error.InnerException is OperationCanceledException ? "computer_use_cancelled" : "computer_ui_unavailable";
            throw error.InnerException;
        }
    }
    [StructLayout(LayoutKind.Sequential)] public struct MouseInput {
        public int dx, dy; public uint mouseData, dwFlags, time; public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Sequential)] public struct KeyboardInput {
        public ushort vk, scan; public uint flags, time; public UIntPtr extra;
    }
    [StructLayout(LayoutKind.Explicit)] public struct InputUnion {
        [FieldOffset(0)] public MouseInput mouse;
        [FieldOffset(0)] public KeyboardInput keyboard;
    }
    [StructLayout(LayoutKind.Sequential)] public struct Input {
        public uint type; public InputUnion data;
    }
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll", SetLastError=true)] static extern uint SendInput(uint count, Input[] inputs, int size);
    [DllImport("user32.dll", SetLastError=true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
    [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll")] static extern bool SwitchDesktop(IntPtr desktop);
    // Reject locked and secure desktops instead of returning an apparently successful input.
    public static void CheckDesktop() {
        DesktopAccessible = false;
        IntPtr desktop = OpenInputDesktop(0, false, 0x0100);
        if (desktop == IntPtr.Zero) { ErrorCode = "desktop_unavailable"; throw new Exception("Cannot access input desktop (Windows error " + Marshal.GetLastWin32Error() + "). Check the interactive session and desktop permissions."); }
        try {
            if (!SwitchDesktop(desktop)) { ErrorCode = "windows_desktop_locked"; throw new Exception("Windows desktop is locked or secure"); }
            DesktopAccessible = true;
        } finally { CloseDesktop(desktop); }
    }
    // All synthesized keys/buttons have matching releases, including error paths.
    static void Send(Input input) {
        if (SendInput(1, new Input[] { input }, Marshal.SizeOf(typeof(Input))) != 1) {
            throw new Exception("Windows rejected input; elevated or secure applications may be inaccessible");
        }
    }
    public static void MovePointer(int x, int y, int left, int top, int width, int height) {
        CheckIndicator();
        Input input = new Input(); input.type = 0;
        input.data.mouse.dx = (int)Math.Round((x - left) * 65535.0 / Math.Max(1, width - 1));
        input.data.mouse.dy = (int)Math.Round((y - top) * 65535.0 / Math.Max(1, height - 1));
        input.data.mouse.dwFlags = 0xC001;
        Send(input);
    }
    public static void Mouse(uint flags, int delta) {
        bool release = flags == 4 || flags == 16 || flags == 64;
        if (!release) { CheckIndicator(); }
        Input input = new Input(); input.type = 0;
        input.data.mouse.dwFlags = flags; input.data.mouse.mouseData = unchecked((uint)delta);
        Send(input);
    }
    public static void Key(ushort vk, bool up, bool unicode) {
        if (!up) { CheckIndicator(); }
        Input input = new Input(); input.type = 1;
        input.data.keyboard.vk = unicode ? (ushort)0 : vk;
        input.data.keyboard.scan = unicode ? vk : (ushort)0;
        input.data.keyboard.flags = (up ? 2u : 0u) | (unicode ? 4u : 0u);
        if (!unicode && (vk == 0x5B || (vk >= 0x21 && vk <= 0x28) || vk == 0x2E)) {
            input.data.keyboard.flags |= 1u;
        }
        Send(input);
    }
}
'@
    [void][CoderDesktop]::SetProcessDPIAware()
    [CoderDesktop]::CheckDesktop()
    [CoderDesktop]::IndicatorType = [CodeR.ComputerUseIndicator]
    [CoderDesktop]::ErrorCode = 'computer_ui_unavailable'
    try {
        $taskIndicatorStopFile = if ($action._control.stopFile) { [string]$action._control.stopFile } else { Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'CodeR\computer-use.cancelled' }
        [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($taskIndicatorStopFile)) | Out-Null
        if ($action._control.indicatorLease -and -not $action._control.indicatorOnly) {
            [CodeR.ComputerUseIndicator]::UseExternal($taskIndicatorStopFile, [string]$action._control.indicatorLease)
        } else {
            [CodeR.ComputerUseIndicator]::Start($taskIndicatorStopFile, ($action.action -eq 'resume'))
        }
        if ($action._control.indicatorOnly) {
            $taskIndicatorLease = [string]$action._control.indicatorLease
            [IO.File]::WriteAllText($taskIndicatorLease + '.ready', $(if ([CodeR.ComputerUseIndicator]::CanExclude()) { 'excluded' } else { 'ready' }))
            while ([IO.File]::Exists($taskIndicatorLease) -and ([DateTime]::UtcNow - [IO.File]::GetLastWriteTimeUtc($taskIndicatorLease)).TotalSeconds -lt 15) {
                [CodeR.ComputerUseIndicator]::Check()
                if ([IO.File]::Exists($taskIndicatorLease + '.hide')) {
                    [CodeR.ComputerUseIndicator]::BeforeCapture()
                    [IO.File]::WriteAllText($taskIndicatorLease + '.hidden', 'hidden')
                } elseif ([IO.File]::Exists($taskIndicatorLease + '.hidden')) {
                    [CodeR.ComputerUseIndicator]::AfterCapture()
                    [IO.File]::Delete($taskIndicatorLease + '.hidden')
                }
                Start-Sleep -Milliseconds 80
            }
            $result = @{ ok=$true; indicatorClosed=$true }
            return
        }
    } catch {
        if ($_.Exception.InnerException -is [OperationCanceledException]) { [CoderDesktop]::ErrorCode = 'computer_use_cancelled' }
        elseif ($_.Exception.InnerException -is [TimeoutException]) { [CoderDesktop]::ErrorCode = 'computer_ui_timeout' }
        throw
    }
    [CoderDesktop]::ErrorCode = $null
    [CoderDesktop]::CheckIndicator()
    $bounds = [Windows.Forms.SystemInformation]::VirtualScreen
    $scale = [Math]::Min(1.0, 1600.0 / $bounds.Width)
    $width = [int][Math]::Floor($bounds.Width * $scale)
    $height = [int][Math]::Floor($bounds.Height * $scale)

    # Screenshot coordinates are mapped back into the physical virtual desktop.
    function Move-Pointer([int]$X, [int]$Y) {
        [CoderDesktop]::CheckIndicator()
        if ($X -lt 0 -or $Y -lt 0 -or $X -ge $width -or $Y -ge $height) {
            throw 'Coordinates are outside the screenshot; take a fresh screenshot'
        }
        $physicalX = $bounds.Left + [int][Math]::Floor($X / $scale)
        $physicalY = $bounds.Top + [int][Math]::Floor($Y / $scale)
        [CoderDesktop]::MovePointer($physicalX, $physicalY, $bounds.Left, $bounds.Top, $bounds.Width, $bounds.Height)
    }

    switch ($action.action) {
        'screenshot' { }
        'resume' { }
        'move' { Move-Pointer $action.x $action.y }
        'click' {
            Move-Pointer $action.x $action.y
            $flags = switch ($action.button) {
                'right' { @(8, 16) }
                'middle' { @(32, 64) }
                default { @(2, 4) }
            }
            $count = 1
            if ($action.clicks -eq 2) { $count = 2 }
            for ($i = 0; $i -lt $count; $i++) {
                try { [CoderDesktop]::Mouse($flags[0], 0) }
                finally { [CoderDesktop]::Mouse($flags[1], 0) }
                Start-Sleep -Milliseconds 70
            }
        }
        'drag' {
            # Validate the destination before holding the mouse button.
            if ($action.toX -ge $width -or $action.toY -ge $height) { throw 'Drag destination outside screenshot' }
            Move-Pointer $action.x $action.y
            try {
                [CoderDesktop]::Mouse(2, 0)
                for ($i = 1; $i -le 20; $i++) {
                    Move-Pointer ($action.x + ($action.toX - $action.x) * $i / 20) ($action.y + ($action.toY - $action.y) * $i / 20)
                    Start-Sleep -Milliseconds 15
                }
            } finally { [CoderDesktop]::Mouse(4, 0) }
        }
        'scroll' {
            Move-Pointer $action.x $action.y
            [CoderDesktop]::Mouse(2048, ([int]$action.delta * 120))
        }
        'type' {
            $text = $action.text.Replace("`r`n", "`n").Replace("`r", "`n")
            foreach ($character in $text.ToCharArray()) {
                $code = [int]$character
                if ($code -eq 13) { continue }
                $unicode = $code -ne 10 -and $code -ne 9
                if ($code -eq 10) { $code = 13 }
                try { [CoderDesktop]::Key($code, $false, $unicode) }
                finally { [CoderDesktop]::Key($code, $true, $unicode) }
            }
        }
        'key' {
            $mapping = @{ CTRL=17; ALT=18; SHIFT=16; WIN=91; ENTER=13; TAB=9; ESC=27; SPACE=32; BACKSPACE=8; DELETE=46; HOME=36; END=35; PAGEUP=33; PAGEDOWN=34; LEFT=37; UP=38; RIGHT=39; DOWN=40 }
            $codes = @()
            foreach ($key in $action.keys) {
                if ($mapping.ContainsKey($key)) { $codes += $mapping[$key] }
                elseif ($key -match '^F([1-9]|1[0-2])$') { $codes += 111 + [int]$Matches[1] }
                elseif ($key -match '^[A-Z0-9]$') { $codes += [int][char]$key }
                else { throw 'Unsupported key' }
            }
            $pressed = @()
            try {
                foreach ($code in $codes) {
                    $pressed += $code
                    [CoderDesktop]::Key($code, $false, $false)
                }
            } finally {
                [array]::Reverse($pressed)
                foreach ($code in $pressed) { [CoderDesktop]::Key($code, $true, $false) }
            }
        }
        default { throw 'Unknown desktop action' }
    }

    Start-Sleep -Milliseconds 180
    [CoderDesktop]::CheckDesktop()
    [CoderDesktop]::CheckIndicator()
    [CodeR.ComputerUseIndicator]::BeforeCapture()
    $bitmap = New-Object Drawing.Bitmap($bounds.Width, $bounds.Height)
    $graphics = $null
    $thumbnail = $null
    $stream = New-Object IO.MemoryStream
    try {
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        $graphics.CopyFromScreen($bounds.Location, [Drawing.Point]::Empty, $bounds.Size)
        $thumbnail = New-Object Drawing.Bitmap($bitmap, (New-Object Drawing.Size($width, $height)))
        $thumbnail.Save($stream, [Drawing.Imaging.ImageFormat]::Jpeg)
        $result = @{ ok=$true; width=$width; height=$height; image=[Convert]::ToBase64String($stream.ToArray()); action=$action.action; sessionId=(Get-Process -Id $PID).SessionId; desktop=@{ accessible=$true } }
        [CoderDesktop]::CheckIndicator()
    } finally {
        if ($graphics) { $graphics.Dispose() }
        if ($thumbnail) { $thumbnail.Dispose() }
        $bitmap.Dispose()
        $stream.Dispose()
    }
} catch {
    $result = @{ ok=$false; error=$_.Exception.Message }
    if ('CoderDesktop' -as [type]) {
        $result.desktop = @{ accessible=[CoderDesktop]::DesktopAccessible }
        $result.errorCode = [CoderDesktop]::ErrorCode
    }
} finally {
    if ('CodeR.ComputerUseIndicator' -as [type]) { [CodeR.ComputerUseIndicator]::Stop() }
    if ($locked) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
    try {
        $json = $result | ConvertTo-Json -Compress
        if ($writer) { $writer.WriteLine($json) }
        else { [Console]::WriteLine($json) }
    } finally {
        if ($writer) { $writer.Dispose() }
        if ($reader) { $reader.Dispose() }
        if ($pipe) { $pipe.Dispose() }
    }
}
