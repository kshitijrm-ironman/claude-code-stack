<#
.SYNOPSIS
    Installs the patched pxpipe build (0.18.4-rct.1) from this checkout.

.DESCRIPTION
    pxpipe 0.18.4 discards the whole history collapse when the rendered image
    count passes the provider cap, which rewrites the entire cached context
    (docs\cache-cliff.md). patches\pxpipe-0.18.4-real-count-trim.patch fixes that;
    patches\pxpipe-proxy-0.18.4-rct.1.tgz is upstream 0.18.4 built with that patch.

    This script checks the package hash, stops the running pxpipe (Windows locks
    the package folder while it runs, so npm fails with EBUSY otherwise), installs
    the package globally over pxpipe-proxy (same path, so the scheduled task and
    VBS launcher keep working), starts the pxpipe-proxy task again and checks that
    the port answers.

    Requires an elevated PowerShell: pxpipe runs as admin via its scheduled task.
    Close Claude Code first - its API path is down while pxpipe is stopped.
    -Uninstall restores upstream 0.18.4 the same way.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\install-pxpipe-patched.ps1
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\install-pxpipe-patched.ps1 -Uninstall
#>
[CmdletBinding()]
param([switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$expected = 'd272deac99b636b55fb9e29ea88e56ceabe23af9f8145173feb398b326752207'
$tgz = Join-Path (Split-Path -Parent $PSScriptRoot) 'patches\pxpipe-proxy-0.18.4-rct.1.tgz'
if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw 'npm is not on PATH' }

$port = 47821
$task = 'pxpipe-proxy'

$id = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = (New-Object Security.Principal.WindowsPrincipal($id)).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host '[fail] needs an elevated PowerShell: pxpipe runs as admin and must be stopped to replace it.' -ForegroundColor Red
    Write-Host '       Close Claude Code, open PowerShell as Administrator, cd to this repo, run this script again.' -ForegroundColor Red
    exit 2
}

if ($Uninstall) {
    $target = 'pxpipe-proxy@0.18.4'
    $label = 'upstream pxpipe-proxy 0.18.4'
} else {
    if (-not (Test-Path $tgz)) { throw "Missing $tgz" }
    $actual = (Get-FileHash -Algorithm SHA256 -Path $tgz).Hash.ToLower()
    if ($actual -ne $expected) { throw "Package hash mismatch: expected $expected, got $actual" }
    $target = $tgz
    $label = 'patched pxpipe-proxy 0.18.4-rct.1'
}

function Get-PortOwner {
    $c = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue |
         Select-Object -First 1
    if ($c) { return [int]$c.OwningProcess }
    return 0
}

$owner = Get-PortOwner
if ($owner -gt 0) {
    Write-Host "==> Stopping pxpipe (pid $owner on port $port)"
    Stop-Process -Id $owner -Force
    for ($i = 0; $i -lt 20 -and (Get-PortOwner) -gt 0; $i++) { Start-Sleep -Milliseconds 500 }
    if ((Get-PortOwner) -gt 0) { throw "pxpipe is still listening on $port; not installing." }
} else {
    Write-Host "==> pxpipe is not running on port $port"
}

Write-Host "==> Installing $label"
$installOk = $true
& npm install -g $target
if ($LASTEXITCODE -ne 0) { $installOk = $false }

# Start pxpipe again whether or not npm succeeded: a failed install leaves the
# previous build in place, and Claude Code needs the proxy either way.
Write-Host "==> Starting scheduled task '$task'"
Start-ScheduledTask -TaskName $task
$up = $false
for ($i = 0; $i -lt 40; $i++) {
    Start-Sleep -Milliseconds 500
    if ((Get-PortOwner) -gt 0) { $up = $true; break }
}

$version = (& pxpipe --version) 2>$null
if ($installOk) { Write-Host "[ok] installed pxpipe version: $version" }
else { Write-Host "[fail] npm install failed; pxpipe on disk is still version: $version" -ForegroundColor Red }
if ($up) { Write-Host "[ok] pxpipe is listening on $port (pid $(Get-PortOwner))" }
else { Write-Host "[fail] pxpipe did not come back on port $port. Run: Start-ScheduledTask -TaskName '$task'" -ForegroundColor Red }
if (-not $installOk -or -not $up) { exit 1 }
