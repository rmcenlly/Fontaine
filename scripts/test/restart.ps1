<#
.SYNOPSIS
  Restart test for M4 (sessions, notes, hot exit) against the release build. Two launches on one
  profile, both through the normal startup restore (src/lib/bench/hotexit.ts):

    1. hotexit-write: makes a note, leaves three files with unsaved edits, builds a second session
       with its own file and note, switches back and quits through the real hot-exit path.
    2. Between launches this script deletes gone.txt and changes changed.txt on disk.
    3. hotexit-verify: checks every tab, note, unsaved edit, conflict and session came back.

  Exits 1 on any failure.

.EXAMPLE
  npx tauri build --no-bundle; pwsh scripts/test/restart.ps1
#>
param(
  [string] $Exe = "$PSScriptRoot/../../src-tauri/target/release/fontaine.exe",
  [int] $TimeoutSeconds = 30
)

$ErrorActionPreference = 'Stop'
$Exe = (Resolve-Path $Exe).Path
$dir = Join-Path $env:TEMP "fontaine-restart-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
$profileDir = Join-Path $dir 'profile'
New-Item -ItemType Directory $dir | Out-Null

$utf8 = [Text.UTF8Encoding]::new($false)
function Write-Fixture([string] $name, [string] $text) { [IO.File]::WriteAllBytes((Join-Path $dir $name), $utf8.GetBytes($text)) }

Write-Fixture 'clean.txt' "clean`n"
Write-Fixture 'hot.txt' "hot base`n"
Write-Fixture 'gone.txt' "gone base`n"
Write-Fixture 'changed.txt' "changed base`n"
Write-Fixture 'work.txt' "work`n"

$results = [System.Collections.Generic.List[object]]::new()
function Add-Result([string] $name, [bool] $ok, [string] $detail = '') { $results.Add([pscustomobject]@{ Check = $name; Pass = $ok; Detail = $detail }) }

function Invoke-Phase([string] $phase) {
  $out = Join-Path $dir "report-$phase.json"
  $psi = New-Object System.Diagnostics.ProcessStartInfo $Exe
  $psi.UseShellExecute = $false
  $psi.Environment['FONTAINE_BENCH'] = "hotexit-$phase"
  $psi.Environment['FONTAINE_BENCH_OUT'] = $out
  $psi.Environment['FONTAINE_BENCH_WORKSPACE'] = $dir
  $psi.Environment['FONTAINE_DATA_DIR'] = $profileDir
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $proc = [System.Diagnostics.Process]::Start($psi)
  if (-not $proc.WaitForExit($TimeoutSeconds * 1000)) {
    & taskkill /PID $proc.Id /T /F *> $null
    Add-Result "$phase finished" $false "no exit within $TimeoutSeconds s (a quit prompt would do this)"
    return $null
  }
  Add-Result "$phase exited by itself" $true "$([int]$sw.ElapsedMilliseconds) ms"
  if (-not (Test-Path $out)) { Add-Result "$phase report" $false "no report (exit code $($proc.ExitCode))"; return $null }
  $report = Get-Content $out -Raw | ConvertFrom-Json
  if ($report.error) { Add-Result "$phase run" $false $report.error }
  foreach ($s in $report.steps) { Add-Result "$($phase): $($s.name)" ([bool]$s.ok) "$($s.detail)" }
  if ($report.switchMs) { Add-Result "$($phase): session switch times" $true "$($report.switchMs -join ', ') ms" }
  $report
}

Invoke-Phase 'write' | Out-Null

# What hot exit left on disk.
$list = { param($kind) @(Get-ChildItem (Join-Path $profileDir $kind) -File -ErrorAction SilentlyContinue | Where-Object Extension -ne '.tmp') }
$b = & $list 'backups'
$n = & $list 'notes'
$s = & $list 'sessions'
Add-Result 'disk: 3 backups after quit' ($b.Count -eq 3) "$($b.Count)"
Add-Result 'disk: 2 notes after quit' ($n.Count -eq 2) "$($n.Count)"
Add-Result 'disk: 2 sessions after quit' ($s.Count -eq 2) "$($s.Count)"
Add-Result 'disk: hot.txt not written' ((Get-Content (Join-Path $dir 'hot.txt') -Raw) -eq "hot base`n")

# Changes made while Fontaine was closed.
Remove-Item (Join-Path $dir 'gone.txt')
Start-Sleep -Milliseconds 50
Write-Fixture 'changed.txt' "changed by someone else`n"

Invoke-Phase 'verify' | Out-Null
Add-Result 'disk: hot.txt saved with the restored edit' ([IO.File]::ReadAllText((Join-Path $dir 'hot.txt')) -eq "hot base`nunsaved edit`n")

$results | Format-Table -AutoSize -Wrap | Out-String -Width 200 | Write-Host
$failed = @($results | Where-Object { -not $_.Pass }).Count
if ($failed) {
  Write-Host "RESTART FAILED: $failed of $($results.Count) checks. Fixtures kept in $dir"
  exit 1
}
Remove-Item -Recurse -Force $dir
Write-Host "RESTART PASSED: $($results.Count) checks"
