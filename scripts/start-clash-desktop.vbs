Option Explicit

Dim shell, files, scriptPath, powershellPath, command, exitCode
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")

If WScript.Arguments.Count <> 1 Then
    WScript.Quit 2
End If

scriptPath = files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "start-clash-desktop.ps1")
powershellPath = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")

If Not files.FileExists(scriptPath) Or Not files.FileExists(WScript.Arguments(0)) Then
    WScript.Quit 2
End If

command = QuoteArgument(powershellPath) & " -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & QuoteArgument(scriptPath) & " -NodePath " & QuoteArgument(WScript.Arguments(0))
exitCode = shell.Run(command, 0, True)
WScript.Quit exitCode

' QuoteArgument wraps a filesystem path and rejects embedded quotation marks.
Function QuoteArgument(path)
    If InStr(path, Chr(34)) > 0 Then
        WScript.Quit 2
    End If

    QuoteArgument = Chr(34) & path & Chr(34)
End Function
