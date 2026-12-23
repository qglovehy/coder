# Select an exact filesystem item through the Windows shell using its parsed item ID.
# Path is the verified absolute path of the file to select.
function Select-CodeRDesktopFile {
    param([Parameter(Mandatory = $true)][string]$Path)

    if (-not ('CodeR.DesktopFileSelection' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

namespace CodeR {
    public static class DesktopFileSelection {
        [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern int SHParseDisplayName(string name, IntPtr binding, out IntPtr item, uint attributes, IntPtr flags);

        [DllImport("shell32.dll", ExactSpelling = true)]
        private static extern int SHOpenFolderAndSelectItems(IntPtr item, uint count, IntPtr children, uint flags);

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr window);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr window);

        [DllImport("user32.dll")]
        private static extern bool ShowWindowAsync(IntPtr window, int command);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr window);

        [DllImport("user32.dll")]
        private static extern bool BringWindowToTop(IntPtr window);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr processId);

        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();

        [DllImport("user32.dll")]
        private static extern bool AttachThreadInput(uint currentThread, uint foregroundThread, bool attach);

        public static bool Show(IntPtr window) {
            if (IsIconic(window)) {
                ShowWindowAsync(window, 9); // SW_RESTORE
                return false;
            }
            if (!IsWindowVisible(window)) {
                ShowWindowAsync(window, 5); // SW_SHOW
                return false;
            }
            if (GetForegroundWindow() == window) {
                return true;
            }
            if (SetForegroundWindow(window)) {
                return GetForegroundWindow() == window;
            }

            uint foregroundThread = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
            uint currentThread = GetCurrentThreadId();
            if (foregroundThread == 0 || foregroundThread == currentThread ||
                !AttachThreadInput(currentThread, foregroundThread, true)) {
                return false;
            }
            try {
                BringWindowToTop(window);
                SetForegroundWindow(window);
                return GetForegroundWindow() == window;
            } finally {
                AttachThreadInput(currentThread, foregroundThread, false);
            }
        }

        public static void Select(string path) {
            IntPtr item = IntPtr.Zero;
            try {
                Marshal.ThrowExceptionForHR(SHParseDisplayName(path, IntPtr.Zero, out item, 0, IntPtr.Zero));
                Marshal.ThrowExceptionForHR(SHOpenFolderAndSelectItems(item, 0, IntPtr.Zero, 0));
            } finally {
                Marshal.FreeCoTaskMem(item);
            }
        }
    }
}
'@
    }

    [CodeR.DesktopFileSelection]::Select($Path)
    $folder = [IO.Path]::GetDirectoryName($Path)
    $shell = New-Object -ComObject Shell.Application
    $deadline = [DateTime]::UtcNow.AddSeconds(5)

    do {
        foreach ($window in $shell.Windows()) {
            try {
                if ([IO.Path]::GetFileName($window.FullName) -ine 'explorer.exe' -or
                    $window.Document.Folder.Self.Path -ine $folder) {
                    continue
                }

                $selected = $window.Document.SelectedItems()
                if ($selected.Count -ne 1 -or $selected.Item(0).Path -ine $Path) {
                    continue
                }

                if ([CodeR.DesktopFileSelection]::Show([IntPtr][long]$window.HWND)) {
                    return
                }
            } catch [System.Runtime.InteropServices.COMException] {
                # An Explorer tab may be switching folders or closing.
            }
        }

        Start-Sleep -Milliseconds 100
    } while ([DateTime]::UtcNow -lt $deadline)

    throw 'Explorer did not show the folder with the requested file selected.'
}
