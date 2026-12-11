<#
.SYNOPSIS
  Fontaine benchmark harness. Measures the release build against the budgets in BUILD_BRIEF.md.

.EXAMPLE
  pwsh scripts/bench/bench.ps1                  # all scenarios available in this milestone
  pwsh scripts/bench/bench.ps1 -Only startup,idle

.NOTES
  Run against a release build:  npx tauri build   (or --no-bundle for exe-only)
  Each in-app scenario launches Fontaine with FONTAINE_BENCH=<scenario> and FONTAINE_BENCH_OUT=<file>;
  the app performs the scenario itself, writes JSON timings and exits.
  Memory = Private Working Set summed over fontaine.exe and every msedgewebview2.exe descendant.
#>
param(
  [string[]] $Only,
  [int] $StartupRuns = 10,
  [int] $IdleSettleSeconds = 10,
  [string] $Exe = "$PSScriptRoot/../../src-tauri/target/release/fontaine.exe",
  [string] $Fixtures = "$env:TEMP/fontaine-bench",
  # Experiment knob: override WebView2 browser arguments for this run (bench mode only).
  [string] $WebviewArgs
)

$ErrorActionPreference = 'Stop'
if ($Only) { $Only = @($Only | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
$Exe = (Resolve-Path $Exe).Path
$results = [ordered]@{ date = (Get-Date).ToString('s'); exe = $Exe; scenarios = [ordered]@{} }
$budgets = [ordered]@{
  # Startup was re-baselined after M1 (see PLAN.md): WebView2 creation alone takes ~700 ms on the
  # reference machine (CrowdStrike + Defender for Endpoint). Pass/fail is Fontaine's own share,
  # navigation start to interactive; the total is reported against the measured baseline.
  startupShareMs = 250; startupTotalBaselineMs = 950; idleMemoryMB = 120; workspaceMemoryMB = 250; openLargeMs = 300
  inquireFirstMs = 150; acquireKeystrokeMs = 16; installerMB = 10
  # M5b: a document view open stays within the workspace budget; so does an open terminal.
  docViewMemoryMB = 250
}

function Want($name) { -not $Only -or $Only -contains $name }

function Get-EpochMs { [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }

function Stop-Fontaine($proc, [int] $graceMs = 0) {
  if ($proc -and $graceMs -gt 0) { $null = $proc.WaitForExit($graceMs) }
  if ($proc -and -not $proc.HasExited) {
    # Kill the whole tree (WebView2 children included).
    & taskkill /PID $proc.Id /T /F *> $null
  }
  Start-Sleep -Milliseconds 400
}

# Launch with a scenario and an isolated profile so restored state does not skew numbers.
function Start-Scenario([string] $scenario, [hashtable] $extraEnv = @{}) {
  $out = Join-Path $env:TEMP "fontaine-bench-$scenario-$([guid]::NewGuid().ToString('N')).json"
  $profileDir = Join-Path $env:TEMP "fontaine-bench-profile"
  $psi = New-Object System.Diagnostics.ProcessStartInfo $Exe
  $psi.UseShellExecute = $false
  $psi.Environment['FONTAINE_BENCH'] = $scenario
  $psi.Environment['FONTAINE_BENCH_OUT'] = $out
  $psi.Environment['FONTAINE_DATA_DIR'] = $profileDir
  if ($WebviewArgs) { $psi.Environment['FONTAINE_BENCH_WEBVIEW_ARGS'] = $WebviewArgs }
  foreach ($k in $extraEnv.Keys) { $psi.Environment[$k] = $extraEnv[$k] }
  $t0 = Get-EpochMs
  $proc = [System.Diagnostics.Process]::Start($psi)
  return @{ proc = $proc; out = $out; t0 = $t0 }
}

function Wait-Report($run, [int] $timeoutMs = 20000) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  while ($sw.ElapsedMilliseconds -lt $timeoutMs) {
    if (Test-Path $run.out) {
      try { return Get-Content $run.out -Raw | ConvertFrom-Json } catch { }
    }
    Start-Sleep -Milliseconds 20
  }
  throw "Scenario timed out waiting for $($run.out)"
}

function Median([double[]] $xs) {
  $s = $xs | Sort-Object
  if ($s.Count % 2) { $s[[int][math]::Floor($s.Count / 2)] } else { ($s[$s.Count / 2 - 1] + $s[$s.Count / 2]) / 2 }
}

# Fixtures -------------------------------------------------------------------------------------
& "$PSScriptRoot/make-fixtures.ps1" -Root $Fixtures | Out-Null

# Cold start -----------------------------------------------------------------------------------
if (Want 'startup') {
  $times = @()
  $phases = [ordered]@{}
  # One warm-up launch so the OS file cache state is comparable between runs.
  # The startup scenario exits by itself after reporting; wait for that instead of killing.
  $w = Start-Scenario 'startup'; $null = Wait-Report $w; Stop-Fontaine $w.proc 5000
  for ($i = 0; $i -lt $StartupRuns; $i++) {
    $r = Start-Scenario 'startup'
    $rep = Wait-Report $r
    $times += [double]($rep.readyEpochMs - $r.t0)
    # Phase breakdown: each mark relative to process launch.
    $points = [ordered]@{ processStart = $rep.processStartEpochMs; setupDone = $rep.setupDoneEpochMs }
    if ($rep.marks) { foreach ($p in $rep.marks.PSObject.Properties) { $points[$p.Name] = $p.Value } }
    foreach ($k in $points.Keys) {
      if ($null -ne $points[$k]) {
        if (-not $phases.Contains($k)) { $phases[$k] = @() }
        $phases[$k] += [double]$points[$k] - $r.t0
      }
    }
    Stop-Fontaine $r.proc 5000
  }
  $breakdown = [ordered]@{}
  foreach ($k in $phases.Keys) { $breakdown[$k] = [math]::Round((Median $phases[$k]), 0) }
  $share = @(); for ($i = 0; $i -lt $phases['ready'].Count; $i++) { $share += $phases['ready'][$i] - $phases['navigationStart'][$i] }
  $shareMs = [math]::Round((Median $share), 0)
  $results.scenarios.startup = [ordered]@{
    medianMs = [math]::Round((Median $times), 0); minMs = ($times | Measure-Object -Minimum).Minimum
    maxMs = ($times | Measure-Object -Maximum).Maximum; runs = $times; breakdownMs = $breakdown; fontaineShareMs = $shareMs
  }
  Write-Host "Startup breakdown (median ms after launch):"
  $breakdown.GetEnumerator() | Sort-Object Value | ForEach-Object { Write-Host ("  {0,-16} {1,6}" -f $_.Key, $_.Value) }
}

# Idle memory ----------------------------------------------------------------------------------
if (Want 'idle') {
  $r = Start-Scenario 'idle'
  $null = Wait-Report $r
  Start-Sleep -Seconds $IdleSettleSeconds
  $mem = & "$PSScriptRoot/memory.ps1" -RootPid $r.proc.Id
  Stop-Fontaine $r.proc
  $results.scenarios.idle = [ordered]@{
    privateWorkingSetMB = $mem.privateWorkingSetMB; privateBytesMB = $mem.privateBytesMB
    processCount = $mem.processCount; processes = $mem.processes
  }
}

# Open a 10 MB file ----------------------------------------------------------------------------
if (Want 'open-large') {
  $times = @()
  for ($i = 0; $i -lt 5; $i++) {
    $r = Start-Scenario 'open-large' @{ FONTAINE_BENCH_FILE = (Join-Path $Fixtures 'large-10mb.txt') }
    $rep = Wait-Report $r 30000
    $times += [double]$rep.firstPaintMs
    Stop-Fontaine $r.proc
  }
  $results.scenarios.'open-large' = [ordered]@{ medianMs = [math]::Round((Median $times), 0); runs = $times }
}

# 50k-file workspace (M2) ---------------------------------------------------------------------
$wsDir = Join-Path $Fixtures 'workspace-50k'
if (Want 'workspace') {
  $r = Start-Scenario 'workspace' @{ FONTAINE_BENCH_WORKSPACE = $wsDir }
  $rep = Wait-Report $r 120000
  Start-Sleep -Seconds $IdleSettleSeconds
  $mem = & "$PSScriptRoot/memory.ps1" -RootPid $r.proc.Id
  Stop-Fontaine $r.proc
  $results.scenarios.workspace = [ordered]@{
    privateWorkingSetMB = $mem.privateWorkingSetMB; indexed = $rep.indexed; tabs = $rep.tabs
    indexMs = [math]::Round($rep.indexMs, 0); error = $rep.error; processes = $mem.processes
  }
}

if (Want 'inquire') {
  $r = Start-Scenario 'inquire' @{ FONTAINE_BENCH_WORKSPACE = $wsDir }
  $rep = Wait-Report $r 120000
  Stop-Fontaine $r.proc 5000
  $results.scenarios.inquire = [ordered]@{ firstResultMs = [math]::Round($rep.firstResultMs, 1); queries = $rep.queries; error = $rep.error }
}

if (Want 'acquire') {
  $r = Start-Scenario 'acquire' @{ FONTAINE_BENCH_WORKSPACE = $wsDir }
  $rep = Wait-Report $r 120000
  Stop-Fontaine $r.proc 5000
  $results.scenarios.acquire = [ordered]@{
    p50Ms = [math]::Round($rep.p50Ms, 1); p95Ms = [math]::Round($rep.p95Ms, 1); maxMs = [math]::Round($rep.maxMs, 1)
    keystrokes = $rep.keystrokes; indexed = $rep.indexed; error = $rep.error
  }
}

# Document views (M5b): HTML preview and the 100-page PDF, opened and paged through ----------------------
foreach ($kind in 'html-preview', 'pdf-js-open', 'pdf-js') {
  if (-not (Want $kind)) { continue }
  if ($kind -eq 'html-preview') {
    $file = Join-Path $Fixtures 'bench-page.html'
    if (-not (Test-Path $file)) {
      # A long, styled article: headings, paragraphs, lists and tables, about 300 KB.
      $sb = [System.Text.StringBuilder]::new()
      [void]$sb.Append('<!doctype html><html><head><meta charset="utf-8"><title>Bench page</title><style>body{font:16px/1.5 Georgia,serif;max-width:46em;margin:2em auto;color:#222}h2{border-bottom:1px solid #ccc}table{border-collapse:collapse}td,th{border:1px solid #bbb;padding:2px 6px}.note{background:#fffbe6;padding:.5em 1em}</style></head><body>')
      for ($i = 1; $i -le 200; $i++) {
        [void]$sb.Append("<h2 id=""s$i"">Section $i</h2><p>Lorem ipsum dolor sit amet, <em>consectetur</em> adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud <a href=""#s$($i+1)"">exercitation</a> ullamco laboris nisi ut aliquip ex ea commodo consequat.</p><ul><li>First point</li><li>Second <code>point()</code></li></ul><p class=""note"">Note $i.</p>`n")
        if ($i % 10 -eq 0) { [void]$sb.Append('<table><tr><th>A</th><th>B</th><th>C</th></tr>' + ("<tr><td>1</td><td>2</td><td>3</td></tr>`n" * 12) + "</table>`n") }
      }
      [void]$sb.Append('</body></html>')
      [IO.File]::WriteAllText($file, $sb.ToString())
    }
  } else {
    $file = Join-Path $Fixtures 'bench-100.pdf'
    if (-not (Test-Path $file)) { & "$PSScriptRoot/make-pdf.ps1" | Out-Null }
  }
  $r = Start-Scenario $kind @{ FONTAINE_BENCH_FILE = $file }
  $rep = Wait-Report $r 120000
  Start-Sleep -Seconds $IdleSettleSeconds
  $mem = & "$PSScriptRoot/memory.ps1" -RootPid $r.proc.Id
  Stop-Fontaine $r.proc
  $results.scenarios.$kind = [ordered]@{
    privateWorkingSetMB = $mem.privateWorkingSetMB; privateBytesMB = $mem.privateBytesMB; processCount = $mem.processCount
    firstPaintMs = [math]::Round([double]$rep.firstPaintMs, 0); scrollMs = [math]::Round([double]$rep.scrollMs, 0)
    canvases = $rep.canvases; canvasMB = $rep.canvasMB; dpr = $rep.dpr; error = $rep.error; processes = $mem.processes
  }
}

# Terminal ------------------------------------------------------------------------------------
# Ctrl+J with the default shell: time to its first output, then memory with it open (the shell,
# its console host and everything they started count, as they would in Task Manager's tree).
if (Want 'terminal') {
  $r = Start-Scenario 'terminal'
  $rep = Wait-Report $r 60000
  Start-Sleep -Seconds $IdleSettleSeconds
  $shells = 'conhost.exe', 'OpenConsole.exe', 'pwsh.exe', 'powershell.exe', 'cmd.exe', 'bash.exe', 'wsl.exe'
  $mem = & "$PSScriptRoot/memory.ps1" -RootPid $r.proc.Id -AlsoInclude $shells
  Stop-Fontaine $r.proc
  $results.scenarios.terminal = [ordered]@{
    privateWorkingSetMB = $mem.privateWorkingSetMB; processCount = $mem.processCount
    firstOutputMs = [math]::Round([double]$rep.firstOutputMs, 0); shell = $rep.shell; error = $rep.error; processes = $mem.processes
  }
}

# Installer size -------------------------------------------------------------------------------
if (Want 'installer') {
  $nsis = Get-ChildItem "$PSScriptRoot/../../src-tauri/target/release/bundle/nsis/*.exe" -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  $results.scenarios.installer = if ($nsis) {
    [ordered]@{ file = $nsis.Name; sizeMB = [math]::Round($nsis.Length / 1MB, 2) }
  } else { [ordered]@{ note = 'no NSIS bundle found; run npx tauri build' } }
  $results.scenarios.exe = [ordered]@{ sizeMB = [math]::Round((Get-Item $Exe).Length / 1MB, 2) }
}

# Report ---------------------------------------------------------------------------------------
$rows = @()
$s = $results.scenarios
if ($s.startup) {
  $rows += [pscustomobject]@{ Metric = 'Startup, Fontaine share (median)'; Value = "$($s.startup.fontaineShareMs) ms"; Budget = "< $($budgets.startupShareMs) ms"; Pass = $s.startup.fontaineShareMs -lt $budgets.startupShareMs }
  $rows += [pscustomobject]@{ Metric = 'Cold start total (median)'; Value = "$($s.startup.medianMs) ms"; Budget = "~$($budgets.startupTotalBaselineMs) ms baseline"; Pass = 'n/a' }
}
if ($s.idle) { $rows += [pscustomobject]@{ Metric = 'Idle memory (all processes)'; Value = "$($s.idle.privateWorkingSetMB) MB"; Budget = "< $($budgets.idleMemoryMB) MB"; Pass = $s.idle.privateWorkingSetMB -lt $budgets.idleMemoryMB } }
if ($s.'open-large') { $rows += [pscustomobject]@{ Metric = 'Open 10 MB file, first paint'; Value = "$($s.'open-large'.medianMs) ms"; Budget = "< $($budgets.openLargeMs) ms"; Pass = $s.'open-large'.medianMs -lt $budgets.openLargeMs } }
if ($s.workspace) { $rows += [pscustomobject]@{ Metric = "50k workspace + 10 tabs memory"; Value = "$($s.workspace.privateWorkingSetMB) MB"; Budget = "< $($budgets.workspaceMemoryMB) MB"; Pass = $s.workspace.privateWorkingSetMB -lt $budgets.workspaceMemoryMB } }
if ($s.workspace) { $rows += [pscustomobject]@{ Metric = "50k index walk"; Value = "$($s.workspace.indexMs) ms ($($s.workspace.indexed) files)"; Budget = 'n/a'; Pass = 'n/a' } }
if ($s.inquire) { $rows += [pscustomobject]@{ Metric = 'Inquire first results (worst query)'; Value = "$($s.inquire.firstResultMs) ms"; Budget = "< $($budgets.inquireFirstMs) ms"; Pass = $s.inquire.firstResultMs -lt $budgets.inquireFirstMs } }
if ($s.acquire) { $rows += [pscustomobject]@{ Metric = 'Acquire per keystroke (p95)'; Value = "$($s.acquire.p95Ms) ms (p50 $($s.acquire.p50Ms), max $($s.acquire.maxMs))"; Budget = "< $($budgets.acquireKeystrokeMs) ms"; Pass = $s.acquire.p95Ms -lt $budgets.acquireKeystrokeMs } }
foreach ($kind in 'html-preview', 'pdf-js-open', 'pdf-js') {
  if (-not $s.$kind) { continue }
  $label = @{ 'html-preview' = 'HTML preview open'; 'pdf-js-open' = '100-page PDF, pdf.js, first page'; 'pdf-js' = '100-page PDF, pdf.js, after paging through' }[$kind]
  $rows += [pscustomobject]@{ Metric = "$label memory"; Value = "$($s.$kind.privateWorkingSetMB) MB ($($s.$kind.processCount) procs, first paint $($s.$kind.firstPaintMs) ms)"; Budget = "< $($budgets.docViewMemoryMB) MB"; Pass = $s.$kind.privateWorkingSetMB -lt $budgets.docViewMemoryMB }
}
if ($s.terminal) { $rows += [pscustomobject]@{ Metric = "Terminal open ($($s.terminal.shell)) memory"; Value = "$($s.terminal.privateWorkingSetMB) MB ($($s.terminal.processCount) procs, first output $($s.terminal.firstOutputMs) ms)"; Budget = "< $($budgets.docViewMemoryMB) MB"; Pass = $s.terminal.privateWorkingSetMB -lt $budgets.docViewMemoryMB } }
if ($s.installer -and $s.installer.sizeMB) { $rows += [pscustomobject]@{ Metric = 'Installer size'; Value = "$($s.installer.sizeMB) MB"; Budget = "< $($budgets.installerMB) MB"; Pass = $s.installer.sizeMB -lt $budgets.installerMB } }

$rows | Format-Table -AutoSize | Out-String | Write-Host

$resDir = Join-Path $PSScriptRoot 'results'
New-Item -ItemType Directory -Force $resDir | Out-Null
$file = Join-Path $resDir ("bench-{0}.json" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
$results | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 $file
Write-Host "Saved $file"
