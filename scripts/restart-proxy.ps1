<#
.SYNOPSIS
    Restart Headroom or pxpipe for real, and prove it.

.DESCRIPTION
    Stop-ScheduledTask does NOT restart either proxy: the task only runs a VBS
    launcher that starts the proxy as a separate process and exits. Stopping the
    task leaves the proxy running; starting it again launches a second copy that
    finds the port taken and quietly exits - so nothing changes.

    This script kills whatever owns the port, starts the task, waits, and passes
    only if a NEW process id owns the port and it answers HTTP. Each step is
    appended to %USERPROFILE%\proxy-restart.log, so the result survives even if
    the caller (e.g. Claude Code, whose own traffic goes through Headroom) loses
    its connection mid-restart.

    Requires an elevated PowerShell (the proxies run as admin via their
    scheduled tasks). Restarting Headroom cuts Claude Code's API path for ~20s,
    so close Claude Code first, or run Claude Code with ANTHROPIC_BASE_URL
    cleared for that session only.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\restart-proxy.ps1 -Proxy headroom
    powershell -ExecutionPolicy Bypass -File .\scripts\restart-proxy.ps1 -Proxy pxpipe
#>
[CmdletBinding()]
param(
    [ValidateSet('headroom', 'pxpipe')][string]$Proxy = 'headroom',
    [int]$WaitSeconds = 25
)

$ErrorActionPreference = 'Stop'

# Both proxy tasks are registered with RunLevel Highest, so the proxies run
# elevated. A non-elevated shell gets "Access is denied" from Stop-Process and
# the restart silently does nothing (seen on the Home Desktop). Refuse early.
$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host '[fail] restart-proxy.ps1 needs an elevated PowerShell: the proxies run as admin.' -ForegroundColor Red
    Write-Host '       Close Claude Code, open PowerShell as Administrator, run this script, then reopen Claude Code normally.' -ForegroundColor Red
    exit 2
}

$spec = @{
    headroom = @{ Port = 8787;  Task = 'Headroom Proxy'; Url = 'http://127.0.0.1:8787/dashboard' }
    pxpipe   = @{ Port = 47821; Task = 'pxpipe-proxy';   Url = 'http://127.0.0.1:47821' }
}[$Proxy]

$log = Join-Path $env:USERPROFILE 'proxy-restart.log'
function Write-Log([string]$Text) {
    $line = (Get-Date -Format s) + ' [' + $Proxy + '] ' + $Text
    Add-Content -Path $log -Value $line
    Write-Host $line
}

function Get-PortOwner([int]$Port) {
    $c = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue |
         Select-Object -First 1
    if ($c) { return [int]$c.OwningProcess }
    return $null
}

$old = Get-PortOwner $spec.Port
Write-Log ('old pid=' + $old)

if ($old) {
    Stop-Process -Id $old -Force
    Write-Log ('killed ' + $old)
}

Start-ScheduledTask -TaskName $spec.Task
Write-Log ('started task ' + $spec.Task + '; waiting ' + $WaitSeconds + 's')
Start-Sleep -Seconds $WaitSeconds

$new = Get-PortOwner $spec.Port
$code = 'none'
try {
    $code = [string](Invoke-WebRequest -Uri $spec.Url -UseBasicParsing -TimeoutSec 5).StatusCode
} catch [System.Net.WebException] {
    # Any HTTP answer (even 4xx) proves the proxy is serving; no response does not.
    if ($_.Exception.Response) { $code = [string][int]$_.Exception.Response.StatusCode }
    else { $code = 'no response' }
} catch {
    $code = 'error: ' + $_.Exception.Message
}
Write-Log ('new pid=' + $new + ' http=' + $code)

$fresh = $new -and ($new -ne $old)
$serving = $code -match '^\d{3}$'
if ($fresh -and $serving) {
    Write-Log 'PASS'
    exit 0
}

Write-Log ('FAIL - check the task: Get-ScheduledTask -TaskName ''' + $spec.Task + ''' ; log: ' + $log)
exit 1
