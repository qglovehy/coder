Option Explicit
Dim shell, files, root, entry, command, result
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
root = files.GetParentFolderName(WScript.ScriptFullName)
entry = files.BuildPath(root, "scripts\show-uninstaller.ps1")
If Not files.FileExists(entry) Then
    MsgBox "CodeR uninstaller is missing: " & entry, 48, "CodeR"
    WScript.Quit 1
End If
command = """" & shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & entry & """"
result = shell.Run(command, 0, True)
WScript.Quit result
