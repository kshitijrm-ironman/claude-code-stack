<#
.SYNOPSIS
    Links every skill in this repo's skills\ folder into ~\.claude\skills.

.DESCRIPTION
    Uses directory junctions (no admin rights needed), so a later `git pull`
    updates the installed skills immediately - nothing to re-copy.
    Idempotent: an existing correct junction is left alone. A real folder of the
    same name is never deleted; it is reported and skipped unless -Force, which
    renames it to <name>.bak-<timestamp> first.
    Not part of install.ps1 - run it on its own, from a normal (non-admin) PowerShell.

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File .\scripts\install-skills.ps1
#>
[CmdletBinding()]
param([switch]$Force)

$ErrorActionPreference = 'Stop'
$repoSkills = Join-Path (Split-Path -Parent $PSScriptRoot) 'skills'
$target     = Join-Path $env:USERPROFILE '.claude\skills'

if (-not (Test-Path $repoSkills)) { throw "No skills folder at $repoSkills" }
if (-not (Test-Path $target)) { New-Item -ItemType Directory -Path $target | Out-Null }

foreach ($skill in Get-ChildItem -Path $repoSkills -Directory) {
    $link = Join-Path $target $skill.Name
    $src  = $skill.FullName

    if (Test-Path $link) {
        $item = Get-Item $link -Force
        $isJunction = [bool]($item.Attributes -band [IO.FileAttributes]::ReparsePoint)
        if ($isJunction) {
            $current = @($item.Target)[0]
            if ($current -and ((Resolve-Path $current).Path -eq (Resolve-Path $src).Path)) {
                Write-Host "[ok]   $($skill.Name) already linked" -ForegroundColor Green
                continue
            }
            # A junction to somewhere else: removing the link never touches its target.
            [IO.Directory]::Delete($link)
        } elseif ($Force) {
            $bak = "$link.bak-$(Get-Date -Format yyyyMMdd-HHmmss)"
            Rename-Item -Path $link -NewName (Split-Path $bak -Leaf)
            Write-Host "[info] existing folder moved to $bak" -ForegroundColor Gray
        } else {
            Write-Host "[skip] $($skill.Name): a real folder already exists at $link (use -Force to back it up and link)" -ForegroundColor Yellow
            continue
        }
    }

    New-Item -ItemType Junction -Path $link -Target $src | Out-Null
    Write-Host "[ok]   $($skill.Name) -> $src" -ForegroundColor Green
}

Write-Host ''
Write-Host 'Restart Claude Code to pick up new skills.' -ForegroundColor Cyan
