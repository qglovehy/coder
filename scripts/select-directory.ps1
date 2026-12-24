# Prepare the Windows folder picker once per helper revision in the private configuration directory.
function Initialize-CodeRDirectoryDialog {
    param(
        [Parameter(Mandatory = $true)][string]$ConfigDirectory,
        [switch]$PrepareOnly
    )

    if (-not $PrepareOnly -and ('CodeR.NativeDirectoryDialog' -as [type])) { return }

    $source = @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace CodeR
{
    public sealed class NativeDirectoryDialog : IDisposable
    {
        private delegate bool WindowCallback(IntPtr window, IntPtr parameter);

        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();

        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentProcessId();

        [DllImport("user32.dll")]
        private static extern bool EnumThreadWindows(uint thread, WindowCallback callback, IntPtr parameter);

        [DllImport("user32.dll")]
        private static extern IntPtr GetWindow(IntPtr window, uint command);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr window);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);

        [DllImport("user32.dll")]
        private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr window);

        private IFileDialog dialog;

        // A modal owned by the foreground CodeR window stays above that window.
        public static IntPtr FindWorkbenchOwner()
        {
            var foreground = GetForegroundWindow();
            uint process;
            if (foreground == IntPtr.Zero ||
                GetWindowThreadProcessId(foreground, out process) == 0)
            {
                return IntPtr.Zero;
            }

            try
            {
                using (var candidate = Process.GetProcessById((int)process))
                {
                    return String.Equals(candidate.ProcessName, "CodeR.Desktop", StringComparison.OrdinalIgnoreCase)
                        ? foreground
                        : IntPtr.Zero;
                }
            }
            catch (ArgumentException)
            {
                return IntPtr.Zero;
            }
            catch (InvalidOperationException)
            {
                return IntPtr.Zero;
            }
            catch (System.ComponentModel.Win32Exception)
            {
                return IntPtr.Zero;
            }
        }

        private static bool IsPickerWindow(IntPtr window, IntPtr owner)
        {
            uint process;
            return window != owner && window != IntPtr.Zero && IsWindowVisible(window)
                && GetWindow(window, 4) == owner // GW_OWNER
                && GetWindowThreadProcessId(window, out process) != 0
                && process == GetCurrentProcessId();
        }

        private static IntPtr FindPickerWindow(IntPtr owner)
        {
            var popup = GetWindow(owner, 6); // GW_ENABLEDPOPUP
            if (IsPickerWindow(popup, owner))
            {
                return popup;
            }
            var result = IntPtr.Zero;
            EnumThreadWindows(GetCurrentThreadId(), (window, parameter) =>
            {
                if (!IsPickerWindow(window, owner))
                {
                    return true;
                }
                result = window;
                return false;
            }, IntPtr.Zero);
            return result;
        }

        // Create the Explorer dialog on the caller's STA desktop thread.
        public NativeDirectoryDialog()
        {
            var type = Type.GetTypeFromCLSID(new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7"));
            dialog = (IFileDialog)Activator.CreateInstance(type);
        }

        // Show a single existing filesystem folder picker owned by owner.
        public string ShowDialog(IntPtr owner)
        {
            uint options;
            dialog.GetOptions(out options);
            // FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR
            dialog.SetOptions(options | 0x20 | 0x40 | 0x800 | 0x8);
            dialog.SetTitle("选择项目目录");
            dialog.SetOkButtonLabel("选择文件夹");
            int result;
            var initialForeground = GetForegroundWindow();
            var visibleTime = new Stopwatch();
            int foregroundChecks = 0;

            // The shell builds its window inside Show. Promote the actual dialog
            // and verify activation after the shell finishes adjusting its Z-order.
            using (var activation = new Timer { Interval = 45 })
            {
                activation.Tick += (sender, args) =>
                {
                    var window = FindPickerWindow(owner);
                    if (window == IntPtr.Zero)
                    {
                        return;
                    }
                    if (!visibleTime.IsRunning)
                    {
                        visibleTime.Start();
                    }
                    // Keep the dialog above its owner without moving, resizing, or raising the owner.
                    var raised = SetWindowPos(window, new IntPtr(-1), 0, 0, 0, 0, 0x0213);
                    var foreground = GetForegroundWindow();
                    if (foreground != window && (foreground == initialForeground || foreground == owner))
                    {
                        SetForegroundWindow(window);
                    }

                    foregroundChecks = raised && GetForegroundWindow() == window ? foregroundChecks + 1 : 0;
                    if (foregroundChecks >= 3 || visibleTime.ElapsedMilliseconds >= 850)
                    {
                        activation.Stop();
                    }
                };
                activation.Start();
                result = dialog.Show(owner);
            }

            if (result == unchecked((int)0x800704C7))
            {
                return null;
            }

            Marshal.ThrowExceptionForHR(result);
            IShellItem item = null;
            IntPtr path = IntPtr.Zero;

            try
            {
                dialog.GetResult(out item);
                // SIGDN_FILESYSPATH returns the actual path without enumerating folder contents.
                item.GetDisplayName(0x80058000, out path);

                return Marshal.PtrToStringUni(path);
            }
            finally
            {
                if (path != IntPtr.Zero)
                {
                    Marshal.FreeCoTaskMem(path);
                }

                if (item != null)
                {
                    Marshal.FinalReleaseComObject(item);
                }
            }
        }

        // Release the native dialog after selection, cancellation or failure.
        public void Dispose()
        {
            if (dialog != null)
            {
                Marshal.FinalReleaseComObject(dialog);
                dialog = null;
            }
        }
    }

    // Keep the complete IFileDialog vtable in its native declaration order.
    [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr owner);
        void SetFileTypes(uint count, IntPtr filters);
        void SetFileTypeIndex(uint index);
        void GetFileTypeIndex(out uint index);
        void Advise(IntPtr events, out uint cookie);
        void Unadvise(uint cookie);
        void SetOptions(uint options);
        void GetOptions(out uint options);
        void SetDefaultFolder(IShellItem folder);
        void SetFolder(IShellItem folder);
        void GetFolder(out IShellItem folder);
        void GetCurrentSelection(out IShellItem item);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string name);
        void GetFileName(out IntPtr name);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string label);
        void GetResult(out IShellItem item);
        void AddPlace(IShellItem item, uint placement);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string extension);
        void Close(int result);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr filter);
    }

    [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IShellItem
    {
        void BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out IntPtr result);
        void GetParent(out IShellItem parent);
        void GetDisplayName(uint format, out IntPtr name);
        void GetAttributes(uint mask, out uint attributes);
        void Compare(IShellItem other, uint hint, out int order);
    }
}
'@

    if (-not $PrepareOnly) {
        $identity = [Security.Principal.WindowsIdentity]::GetCurrent()

        try {
            $principal = [Security.Principal.WindowsPrincipal]::new($identity)
            $elevated = $identity.IsSystem -or $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
        } finally {
            $identity.Dispose()
        }

        if ($elevated) {
            # A privileged process must not load a library from the user's writable profile.
            Add-Type -TypeDefinition $source -ReferencedAssemblies 'System.Windows.Forms' -ErrorAction Stop
            return
        }
    }

    $hasher = [Security.Cryptography.SHA256]::Create()

    try {
        $fingerprint = [BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($source))).Replace('-', '')
    } finally {
        $hasher.Dispose()
    }
    $assembly = Join-Path $ConfigDirectory ('desktop-picker-' + $fingerprint + '.dll')
    $cached = Get-Item -LiteralPath $assembly -ErrorAction SilentlyContinue

    if ($cached -and ($cached -isnot [IO.FileInfo] -or ($cached.Attributes -band [IO.FileAttributes]::ReparsePoint))) {
        throw '目录选择器缓存路径无效。'
    }

    if (-not $cached) {
        $pending = Join-Path $ConfigDirectory ('desktop-picker-' + [Guid]::NewGuid().ToString('N') + '.next.dll')

        try {
            Add-Type -TypeDefinition $source -ReferencedAssemblies 'System.Windows.Forms' -OutputAssembly $pending -ErrorAction Stop

            try {
                [IO.File]::Move($pending, $assembly)
            } catch [IO.IOException] {
                # Another process may have prepared the same revision.
                if (-not (Test-Path -LiteralPath $assembly -PathType Leaf)) { throw }
            }
        } finally {
            if (Test-Path -LiteralPath $pending -PathType Leaf) {
                Remove-Item -LiteralPath $pending -ErrorAction SilentlyContinue
            }
        }
    }

    if (-not $PrepareOnly) {
        [void][Reflection.Assembly]::Load([IO.File]::ReadAllBytes($assembly))
    }
}

# Open the system folder window and return the selected path, or null after cancellation.
function Select-CodeRDirectory {
    param([Parameter(Mandatory = $true)][string]$ConfigDirectory)

    Add-Type -AssemblyName System.Windows.Forms
    Initialize-CodeRDirectoryDialog -ConfigDirectory $ConfigDirectory

    $dialog = New-Object CodeR.NativeDirectoryDialog
    $owner = $null

    try {
        $workbench = [CodeR.NativeDirectoryDialog]::FindWorkbenchOwner()
        if ($workbench -ne [IntPtr]::Zero) {
            return $dialog.ShowDialog($workbench)
        }

        $owner = New-Object System.Windows.Forms.Form
        $owner.TopMost = $true
        $owner.ShowInTaskbar = $false
        $owner.Opacity = 0

        # A shown topmost owner makes the native dialog topmost without flashing an extra window.
        $owner.Show()
        $owner.Activate()

        return $dialog.ShowDialog($owner.Handle)
    } finally {
        $dialog.Dispose()
        if ($null -ne $owner) { $owner.Dispose() }
    }
}
