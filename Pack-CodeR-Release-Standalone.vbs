Option Explicit

Dim shell, files, root, entry, result, failure
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
root = files.GetParentFolderName(WScript.ScriptFullName)
entry = files.BuildPath(root, "Pack-CodeR-Release-Standalone.cmd")

If Not files.FileExists(entry) Then
    ShowError "CodeR source packaging is incomplete. Missing file:" & vbCrLf & entry
    WScript.Quit 1
End If

shell.CurrentDirectory = root
On Error Resume Next
result = shell.Run("""" & entry & """", 1, True)
If Err.Number <> 0 Then
    failure = Err.Description
    On Error GoTo 0
    ShowError "CodeR source packaging could not start:" & vbCrLf & failure
    WScript.Quit 1
End If
On Error GoTo 0
WScript.Quit result

' Report launcher errors in the active Windows script host.
' message identifies the missing entry or the process launch failure.
Sub ShowError(message)
    If LCase(files.GetFileName(WScript.FullName)) = "cscript.exe" Then
        WScript.StdErr.WriteLine message
    Else
        MsgBox message, 48, "CodeR"
    End If
End Sub
