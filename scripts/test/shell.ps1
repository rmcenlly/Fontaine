<#
.SYNOPSIS
  Checks Explorer integration end to end: installs the NSIS build silently (per user), checks the
  context-menu registry keys, runs Explorer's exact "Open with Fontaine" command line against a
  running Fontaine and checks the file lands as a tab in that window (single instance), then
  uninstalls and checks every key and file is gone.
.NOTES
  Refuses to run if Fontaine is already installed or running, so it never replaces or removes the
  user's own copy and never hands a test file to the user's window. Uses a throwaway profile.
.EXAMPLE
  pwsh scripts/test/shell.ps1
#>
param([int] $TimeoutSeconds = 30)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$setup = Get-ChildItem (Join-Path $repo "src-tauri/target/release/bundle/nsis") -Filter "*-setup.exe" | Sort-Object LastWriteTime | Select-Object -Last 1
if (-not $setup) { throw "No NSIS installer; run 'npx tauri build' first" }

$classes = "HKCU:\Software\Classes"
$keys = @(
  "$classes\*\shell\Fontaine",
  "$classes\Directory\shell\Fontaine",
  "$classes\Directory\Background\shell\Fontaine",
  "$classes\Applications\fontaine.exe"
)
$uninstallKey = Get-ChildItem "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall" -ErrorAction SilentlyContinue |
  Where-Object { (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).DisplayName -eq "Fontaine" }
if ($uninstallKey) { throw "Fontaine is already installed for this user; this test would replace and then remove it. Uninstall it first." }
if (Get-Process fontaine -ErrorAction SilentlyContinue) { throw "Fontaine is running; close it first so the test's second launch can't reach your window." }
foreach ($k in $keys) { if (Test-Path -LiteralPath $k) { throw "Leftover key from an earlier run: $k" } }

$results = [System.Collections.Generic.List[object]]::new()
function Add-Result([string] $name, [bool] $ok, [string] $detail = '') { $results.Add([pscustomobject]@{ Check = $name; Pass = $ok; Detail = $detail }) }
function Command-Of([string] $key) { (Get-ItemProperty -LiteralPath "$key\command" -ErrorAction SilentlyContinue).'(default)' }

$work = Join-Path ([IO.Path]::GetTempPath()) "fontaine-shell-$PID"
New-Item -ItemType Directory -Force $work | Out-Null
$profileDir = Join-Path $work "profile"
$installDir = $null

try {
  # Install -------------------------------------------------------------------------------------
  $p = Start-Process $setup.FullName -ArgumentList "/S" -PassThru -Wait
  Add-Result "install exit code" ($p.ExitCode -eq 0) "exit $($p.ExitCode)"
  $uninstallKey = Get-ChildItem "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall" |
    Where-Object { (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).DisplayName -eq "Fontaine" }
  $installDir = (Get-ItemProperty $uninstallKey.PSPath).InstallLocation.Trim('"')
  $exe = Join-Path $installDir "fontaine.exe"
  Add-Result "installed exe" (Test-Path $exe) $exe

  # Registry ------------------------------------------------------------------------------------
  $fileCmd = Command-Of "$classes\*\shell\Fontaine"
  Add-Result "file verb" ($fileCmd -eq "`"$exe`" `"%1`"") $fileCmd
  Add-Result "file verb label" ((Get-ItemProperty -LiteralPath "$classes\*\shell\Fontaine").'(default)' -eq "Open with Fontaine")
  Add-Result "folder verb" ((Command-Of "$classes\Directory\shell\Fontaine") -eq "`"$exe`" `"%V`"")
  Add-Result "folder background verb" ((Command-Of "$classes\Directory\Background\shell\Fontaine") -eq "`"$exe`" `"%V`"")
  Add-Result "Open with entry" ((Command-Of "$classes\Applications\fontaine.exe\shell\open") -eq "`"$exe`" `"%1`"")
  $types = (Get-Item -LiteralPath "$classes\Applications\fontaine.exe\SupportedTypes").Property
  Add-Result "Open with types" ($types -contains ".md" -and $types -contains ".txt") "$($types.Count) types"

  # Single instance via Explorer's command line -------------------------------------------------
  # Exactly what Explorer runs for a right-clicked file.
  function Start-Explorer([string] $file) {
    $exePart, $argPart = $fileCmd.Replace("%1", $file) -split '"\s+', 2
    Start-Process $exePart.Trim('"') -ArgumentList $argPart -PassThru
  }
  $files = 1..5 | ForEach-Object { $f = Join-Path $work "picked $_.txt"; [IO.File]::WriteAllText($f, "file $_`n"); $f }
  $env:FONTAINE_DATA_DIR = $profileDir
  $env:FONTAINE_SINGLE_INSTANCE = "1"
  # Four files selected and opened together: Explorer starts four processes at once. The first
  # becomes the window; the others hand over while its webview is still loading.
  $burst = $files[0..3] | ForEach-Object { Start-Explorer $_ }
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  do { Start-Sleep -Milliseconds 300; $alive = @($burst | Where-Object { -not $_.HasExited }) } while ($alive.Count -gt 1 -and (Get-Date) -lt $deadline)
  Add-Result "burst: all but one process exit" ($alive.Count -eq 1) "$($alive.Count) still running"
  $first = $alive[0]
  while ($first -and -not $first.MainWindowHandle -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200; $first.Refresh() }
  Add-Result "window shown" ([bool]($first -and $first.MainWindowHandle))
  Start-Sleep -Seconds 2
  # One more, once the window is up (the everyday case).
  $late = Start-Explorer $files[4]
  Add-Result "later launch hands over and exits" ($late.WaitForExit(10000)) "exit $($late.ExitCode)"
  # "Open folder in Fontaine" on a folder: the window opens it as its workspace.
  $folderCmd = (Command-Of "$classes\Directory\shell\Fontaine").Replace("%V", $work.TrimEnd('\'))
  $exePart, $argPart = $folderCmd -split '"\s+', 2
  $folderLaunch = Start-Process $exePart.Trim('"') -ArgumentList $argPart -PassThru
  Add-Result "folder launch hands over and exits" ($folderLaunch.WaitForExit(10000)) "exit $($folderLaunch.ExitCode)"
  Start-Sleep -Seconds 1
  $running = @(Get-Process fontaine -ErrorAction SilentlyContinue)
  Add-Result "one Fontaine process" ($running.Count -eq 1) "$($running.Count) running"
  # Close the window normally: Fontaine saves its open tabs to the profile on the way out.
  if ($first) {
    $null = $first.CloseMainWindow()
    if (-not $first.WaitForExit(10000)) { Stop-Process -Id $first.Id -Force }
  }
  $state = Get-Content (Join-Path $profileDir "state.json") -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
  $tabPaths = @($state.tabs | ForEach-Object { $_.path })
  $missing = @($files | Where-Object { $tabPaths -notcontains $_ })
  Add-Result "all 5 files open as tabs in one window" ($missing.Count -eq 0) $(if ($missing) { "missing: $($missing -join ', ')" } else { "$($tabPaths.Count) tabs" })
  Add-Result "folder opened as the workspace" ($state.workspace.root -eq $work.TrimEnd('\')) "root: $($state.workspace.root)"
}
finally {
  Remove-Item Env:FONTAINE_DATA_DIR, Env:FONTAINE_SINGLE_INSTANCE -ErrorAction SilentlyContinue
  Get-Process fontaine -ErrorAction SilentlyContinue | Stop-Process -Force
  # Uninstall -----------------------------------------------------------------------------------
  if ($installDir -and (Test-Path (Join-Path $installDir "uninstall.exe"))) {
    $u = Start-Process (Join-Path $installDir "uninstall.exe") -ArgumentList "/S" -PassThru -Wait
    # The NSIS uninstaller copies itself to %TEMP% and returns at once; wait for the copy to finish.
    $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
    while ((Test-Path (Join-Path $installDir "fontaine.exe")) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 300 }
    Start-Sleep -Seconds 1
    Add-Result "uninstall exit code" ($u.ExitCode -eq 0) "exit $($u.ExitCode)"
  }
  foreach ($k in $keys) { Add-Result "removed: $($k.Replace($classes + '\', ''))" (-not (Test-Path -LiteralPath $k)) }
  Add-Result "removed: install folder" (-not ($installDir -and (Test-Path (Join-Path $installDir "fontaine.exe")))) "$installDir"
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}

$results | Format-Table -AutoSize -Wrap | Out-String -Width 200 | Write-Host
$failed = @($results | Where-Object { -not $_.Pass }).Count
if ($failed) { Write-Host "SHELL FAILED: $failed of $($results.Count) checks"; exit 1 }
Write-Host "SHELL PASSED: $($results.Count) checks"
