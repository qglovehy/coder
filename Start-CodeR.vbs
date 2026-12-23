Option Explicit
Dim shell, files, root, command, mode, result, entry, failure
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
root = files.GetParentFolderName(WScript.ScriptFullName)
entry = files.BuildPath(root, "scripts\show-installer.ps1")
If Not files.FileExists(entry) Then
    ShowError "CodeR installation is incomplete. Missing file:" & vbCrLf & entry & vbCrLf & vbCrLf & "Fully extract the CodeR package, including the scripts folder, then try again."
    WScript.Quit 1
End If
mode = ""
If WScript.Arguments.Count > 0 Then
    If WScript.Arguments(0) = "--open" Then mode = " -AutoStart"
End If
command = """" & shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & entry & """" & mode
On Error Resume Next
result = shell.Run(command, 0, True)
If Err.Number <> 0 Then
    failure = Err.Description
    On Error GoTo 0
    ShowError "CodeR could not start Windows PowerShell:" & vbCrLf & failure
    WScript.Quit 1
End If
On Error GoTo 0
If result <> 0 And result <> 2 Then ShowError "CodeR could not start. Check that the package is fully extracted. See logs\launcher-error.log in your CodeR configuration folder."
WScript.Quit result

' Report the concrete error in GUI mode and also expose it to console-host tests.
' message contains the missing file or the Windows launch failure.
Sub ShowError(message)
    On Error Resume Next
    WScript.StdErr.WriteLine message
    MsgBox message, 48, "CodeR"
    On Error GoTo 0
End Sub
