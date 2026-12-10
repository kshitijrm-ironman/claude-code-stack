<#
.SYNOPSIS
    Registers pxguard (tools\pxguard) in Claude Code's user settings.

.DESCRIPTION
    Thin wrapper around tools\pxguard\install.mjs. Adds a UserPromptSubmit hook
    and, if no other status line is configured, a status line. Both point at this
    checkout, so a later `git pull` updates pxguard with nothing to re-copy.
    A timestamped backup of settings.json is written before any change.
    Not part of install.ps1 - run it on its own, from a normal (non-admin) PowerShell.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\install-pxguard.ps1
.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\install-pxguard.ps1 -DryRun
#>
[CmdletBinding()]
param([switch]$DryRun, [switch]$Force, [switch]$Uninstall)

$ErrorActionPreference = 'Stop'
$installer = Join-Path (Split-Path -Parent $PSScriptRoot) 'tools\pxguard\install.mjs'
if (-not (Test-Path $installer)) { throw "Missing $installer" }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'node is not on PATH' }

$nodeArgs = @($installer)
if ($DryRun)    { $nodeArgs += '--dry-run' }
if ($Force)     { $nodeArgs += '--force' }
if ($Uninstall) { $nodeArgs += '--uninstall' }

& node @nodeArgs
exit $LASTEXITCODE
