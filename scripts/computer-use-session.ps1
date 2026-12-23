$ErrorActionPreference = 'Stop'
$pipe = $null
$reader = $null
$writer = $null
$folder = $null
$registered = $false
$task = $null
$taskName = 'CodeRComputer-' + [Guid]::NewGuid().ToString('N')

try {
    $request = [Console]::In.ReadLine()
    $indicatorOnly = ($request | ConvertFrom-Json)._control.indicatorOnly
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()

    # The random, user-only pipe carries both input and screenshots in memory.
    $security = New-Object IO.Pipes.PipeSecurity
    $security.SetAccessRuleProtection($true, $false)
    $security.AddAccessRule((New-Object IO.Pipes.PipeAccessRule($identity.User, [IO.Pipes.PipeAccessRights]::FullControl, [Security.AccessControl.AccessControlType]::Allow)))
    $pipe = New-Object IO.Pipes.NamedPipeServerStream($taskName, [IO.Pipes.PipeDirection]::InOut, 1, [IO.Pipes.PipeTransmissionMode]::Byte, [IO.Pipes.PipeOptions]::Asynchronous, 4096, 4096, $security)
    $connection = $pipe.BeginWaitForConnection($null, $null)

    $scheduler = New-Object -ComObject 'Schedule.Service'
    $scheduler.Connect()
    $folder = $scheduler.GetFolder('\')
    $definition = $scheduler.NewTask(0)
    $definition.Principal.UserId = $identity.User.Value
    $definition.Principal.LogonType = 3 # InteractiveToken, never S4U or another user's desktop.
    $definition.Principal.RunLevel = 0
    $definition.Settings.Hidden = $true
    $definition.Settings.DisallowStartIfOnBatteries = $false
    $definition.Settings.StopIfGoingOnBatteries = $false
    $definition.Settings.ExecutionTimeLimit = if ($indicatorOnly) { 'PT2H' } else { 'PT25S' }
    $action = $definition.Actions.Create(0)
    $action.Path = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $launcher = Join-Path $PSScriptRoot 'computer-use-session.vbs'
    $action.Arguments = '//B //NoLogo "{0}" "{1}"' -f $launcher, $taskName
    $task = $folder.RegisterTaskDefinition($taskName, $definition, 2, $identity.User.Value, $null, 3)
    $registered = $true
    $running = $task.Run($null)

    if (-not $connection.AsyncWaitHandle.WaitOne(10000)) {
        throw ('Interactive desktop worker did not connect. Sign in to Windows as ' + $identity.Name + ' and check Task Scheduler permissions. Task result: ' + $task.LastTaskResult)
    }

    $pipe.EndWaitForConnection($connection)
    $reader = New-Object IO.StreamReader($pipe, (New-Object Text.UTF8Encoding($false)))
    $writer = New-Object IO.StreamWriter($pipe, (New-Object Text.UTF8Encoding($false)))
    $writer.AutoFlush = $true
    $writer.WriteLine($request)
    $response = $reader.ReadLineAsync()

    if (-not $response.Wait($(if ($indicatorOnly) { 7200000 } else { 17000 }))) {
        throw 'Interactive desktop action timed out; inspect the screen before retrying'
    }

    if (-not $response.Result) { throw 'Interactive desktop worker disconnected without a result' }
    [Console]::WriteLine($response.Result)
} catch {
    [Console]::WriteLine((@{ ok=$false; error=('Desktop session bridge failed: ' + $_.Exception.Message) } | ConvertTo-Json -Compress))
} finally {
    if ($registered) {
        try {
            if ($running) {
                try { $running.Stop() }
                catch [Runtime.InteropServices.COMException] {
                    # A one-shot worker may already have exited after returning its result.
                    if ($_.Exception.HResult -ne -2147216629) { throw }
                }
            }
        }
        finally { $folder.DeleteTask($taskName, 0) }
    }
    if ($writer) { $writer.Dispose() }
    if ($reader) { $reader.Dispose() }
    if ($pipe) { $pipe.Dispose() }
}
