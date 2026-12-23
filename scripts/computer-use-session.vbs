Option Explicit
Dim shell, files, pattern, pipeName, worker, powershell, command, result
If WScript.Arguments.Count <> 1 Then WScript.Quit 1
pipeName = WScript.Arguments(0)
Set pattern = New RegExp
pattern.Pattern = "^CodeRComputer-[a-f0-9]{32}$"
If Not pattern.Test(pipeName) Then WScript.Quit 1
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
worker = files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "computer-use-windows.ps1")
powershell = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")
command = Chr(34) & powershell & Chr(34) & " -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Chr(34) & worker & Chr(34) & " -PipeName " & Chr(34) & pipeName & Chr(34)
result = shell.Run(command, 0, True)
WScript.Quit result
