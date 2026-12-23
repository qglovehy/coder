$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot '..\start-agent.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$parseErrors)

if ($parseErrors.Count -gt 0) {
    throw ($parseErrors | Out-String)
}

$helper = $ast.Find({ param($entry) $entry -is [Management.Automation.Language.FunctionDefinitionAst] -and $entry.Name -eq 'Wait-AgentReady' }, $true)

if (-not $helper) {
    throw 'Missing shared agent readiness check.'
}

# Use virtual elapsed time to reproduce slow first startup without launching or stopping services.
. ([scriptblock]::Create($helper.Extent.Text.Replace('[DateTime]::UtcNow', '$script:now')))
$logDirectory = 'fixture-logs'
$script:now = [DateTime]::UtcNow
$script:readyAt = $script:now.AddSeconds(35)
$script:probeCount = 0
$script:exitOnRefresh = $false
$process = [pscustomobject]@{ Id = 42; HasExited = $false }
$process | Add-Member ScriptMethod Refresh { $this.HasExited = $script:exitOnRefresh }

# Check only the owned fixture PID; LocalPort, State and OwningProcess mirror the system query.
function Get-NetTCPConnection {
    [CmdletBinding()]
    param([int]$LocalPort, [string]$State, [int]$OwningProcess)

    if ($LocalPort -ne 8787 -or $State -ne 'Listen' -or $OwningProcess -ne 42) {
        throw 'Readiness must use the configured port and verified process.'
    }

    $script:probeCount++

    if ($script:now -ge $script:readyAt) {
        return [pscustomobject]@{ OwningProcess = 42 }
    }
}

# Advance virtual time by Milliseconds instead of waiting in real time.
function Start-Sleep {
    param([int]$Milliseconds)

    $script:now = $script:now.AddMilliseconds($Milliseconds)
}

# Capture Message without writing user configuration or logs.
function Write-AgentStartupLog {
    param([string]$Message)

    $script:readyLog = $Message
}

# Verify Action fails with Message, preserving unexpected failures.
function Assert-ReadinessFailure {
    param([scriptblock]$Action, [string]$Message)

    try {
        & $Action
    }
    catch {
        if (-not $_.Exception.Message.Contains($Message)) {
            throw
        }

        return
    }

    throw ('Missing failure: ' + $Message)
}

Wait-AgentReady -AgentProcess $process -Port 8787

if ($script:probeCount -lt 80 -or $script:readyLog -notlike '*PID: 42') {
    throw 'Cold startup must wait beyond 30 seconds and record actual readiness.'
}

$script:probeCount = 0

Wait-AgentReady -AgentProcess $process -Port 8787

if ($script:probeCount -ne 1) {
    throw 'An already ready process must return immediately.'
}

$script:readyAt = $script:now.AddMinutes(10)

Assert-ReadinessFailure { Wait-AgentReady -AgentProcess $process -Port 8787 -TimeoutSeconds 1 } 'readiness timed out'

$script:exitOnRefresh = $true

Assert-ReadinessFailure { Wait-AgentReady -AgentProcess $process -Port 8787 } 'exited during startup'

$source = [IO.File]::ReadAllText($scriptPath)

if ($source -notmatch 'Wait-AgentReady -AgentProcess \(Get-Process' -or $source -notmatch 'Wait-AgentReady -AgentProcess \$agentProcess') {
    throw 'Both reused and newly launched agents must verify readiness.'
}

Write-Output 'Agent readiness checks passed: cold startup, immediate reuse, bounded timeout, early exit and owned PID.'
