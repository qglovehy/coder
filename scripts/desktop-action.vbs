Option Explicit

Dim files, shell, helper, executable, command, result
Set files = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
helper = files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "desktop-action.ps1")
executable = shell.ExpandEnvironmentStrings("%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe")
command = """" & executable & """ -NoProfile -STA -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & helper & """"
result = shell.Run(command, 0, True)
WScript.Quit result
