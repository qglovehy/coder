# Open the system folder window and return the selected path, or null after cancellation.
function Select-CodeRDirectory {
    Add-Type -AssemblyName System.Windows.Forms

    if (-not ('CodeR.NativeDirectoryDialog' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

namespace CodeR
{
    public sealed class NativeDirectoryDialog : IDisposable
    {
        private IFileDialog dialog;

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
            var result = dialog.Show(owner);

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
    }

    $dialog = New-Object CodeR.NativeDirectoryDialog
    $owner = New-Object System.Windows.Forms.Form

    try {
        $owner.TopMost = $true
        $owner.ShowInTaskbar = $false
        $owner.Opacity = 0

        # A shown topmost owner makes the native dialog topmost without flashing an extra window.
        $owner.Show()
        $owner.Activate()

        return $dialog.ShowDialog($owner.Handle)
    } finally {
        $dialog.Dispose()
        $owner.Dispose()
    }
}
