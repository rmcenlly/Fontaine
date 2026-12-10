<#
.SYNOPSIS
  Screenshots Fontaine (release build) on the explorer, Inquire and Acquire, with this repo open.
.EXAMPLE
  pwsh scripts/dev/shots.ps1 -OutDir .impeccable/review/m2
#>
param([string] $OutDir = ".impeccable/review/m2")
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$exe = Join-Path $repo "src-tauri/target/release/fontaine.exe"
New-Item -ItemType Directory -Force $OutDir | Out-Null
foreach ($view in "explorer", "inquire", "acquire") {
  $env:FONTAINE_BENCH = "shot-$view"
  $env:FONTAINE_BENCH_WORKSPACE = $repo
  $env:FONTAINE_BENCH_FILE = "src/lib/workspace/workspace.svelte.ts,src/components/Inquire.svelte,PLAN.md"
  $p = Start-Process $exe -PassThru
  Start-Sleep -Seconds 4
  & (Join-Path $PSScriptRoot "shot.ps1") -Out (Join-Path $OutDir "$view.png")
  Stop-Process -Id $p.Id -Force
  Start-Sleep -Milliseconds 500
}
Remove-Item Env:FONTAINE_BENCH, Env:FONTAINE_BENCH_WORKSPACE, Env:FONTAINE_BENCH_FILE
