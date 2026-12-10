<#
.SYNOPSIS
    Installs the patched pxpipe build (0.18.4-rct.1) from this checkout.

.DESCRIPTION
    pxpipe 0.18.4 discards the whole history collapse when the rendered image
    count passes the provider cap, which rewrites the entire cached context
    (docs\cache-cliff.md). patches\pxpipe-0.18.4-real-count-trim.patch fixes that;
    patches\pxpipe-proxy-0.18.4-rct.1.tgz is upstream 0.18.4 built with that patch.

    This script checks the package hash, installs it globally over pxpipe-proxy
    (same path, so the scheduled task and VBS launcher keep working), and prints
    the installed version. It does NOT restart pxpipe: run
    scripts\restart-proxy.ps1 -Proxy pxpipe from an elevated PowerShell after it.

    Run from a normal (non-admin) PowerShell. -Uninstall restores upstream 0.18.4.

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

if ($Uninstall) {
    Write-Host '==> Restoring upstream pxpipe-proxy 0.18.4'
    & npm install -g pxpipe-proxy@0.18.4
    if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }
} else {
    if (-not (Test-Path $tgz)) { throw "Missing $tgz" }
    $actual = (Get-FileHash -Algorithm SHA256 -Path $tgz).Hash.ToLower()
    if ($actual -ne $expected) { throw "Package hash mismatch: expected $expected, got $actual" }
    Write-Host '==> Installing patched pxpipe-proxy 0.18.4-rct.1'
    & npm install -g $tgz
    if ($LASTEXITCODE -ne 0) { throw 'npm install failed' }
}

$version = (& pxpipe --version) 2>$null
Write-Host "[ok] installed pxpipe version: $version"
Write-Host ''
Write-Host 'pxpipe is still running the old code until it is restarted.'
Write-Host 'Close Claude Code, open PowerShell as Administrator, then run:'
Write-Host '    powershell -ExecutionPolicy Bypass -File .\scripts\restart-proxy.ps1 -Proxy pxpipe'
