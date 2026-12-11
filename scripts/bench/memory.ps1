<#
.SYNOPSIS
  Total memory across a process and all of its descendants (fontaine.exe + msedgewebview2.exe tree).
.DESCRIPTION
  Reports Private Working Set (what Task Manager's "Memory" column shows) and Private Bytes (commit),
  summed across the whole tree. Returns a PSCustomObject; use -Json for machine output.
#>
param(
  [Parameter(Mandatory)] [int] $RootPid,
  # Other children of Fontaine to count (the terminal's shell and its console host).
  [string[]] $AlsoInclude = @(),
  [switch] $Json
)

$all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, PrivatePageCount
$children = @{}
foreach ($p in $all) {
  $key = [int]$p.ParentProcessId
  if (-not $children.ContainsKey($key)) { $children[$key] = New-Object System.Collections.Generic.List[object] }
  $children[$key].Add($p)
}

$tree = New-Object System.Collections.Generic.List[object]
$queue = New-Object System.Collections.Generic.Queue[int]
$root = $all | Where-Object { $_.ProcessId -eq $RootPid }
if (-not $root) { throw "Process $RootPid not found" }
$tree.Add($root)
$queue.Enqueue($RootPid)
while ($queue.Count -gt 0) {
  $id = $queue.Dequeue()
  if ($children.ContainsKey($id)) {
    foreach ($c in $children[$id]) {
      # Only WebView2 belongs to Fontaine's tree. Windows reuses PIDs, so an unrelated app whose
      # parent PID happens to match a WebView2 process would otherwise be counted.
      if ($c.Name -ne 'msedgewebview2.exe' -and $AlsoInclude -notcontains $c.Name) { continue }
      $tree.Add($c); $queue.Enqueue([int]$c.ProcessId)
    }
  }
}

$ids = $tree | ForEach-Object { [int]$_.ProcessId }
$perf = Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Property IDProcess, WorkingSetPrivate |
  Where-Object { $ids -contains [int]$_.IDProcess }

$wsPrivate = ($perf | Measure-Object -Property WorkingSetPrivate -Sum).Sum
$privateBytes = ($tree | Measure-Object -Property PrivatePageCount -Sum).Sum

$detail = foreach ($p in $tree) {
  $pp = $perf | Where-Object { [int]$_.IDProcess -eq [int]$p.ProcessId } | Select-Object -First 1
  [pscustomobject]@{
    pid = [int]$p.ProcessId
    name = $p.Name
    privateWorkingSetMB = if ($pp) { [math]::Round($pp.WorkingSetPrivate / 1MB, 1) } else { $null }
    privateBytesMB = [math]::Round($p.PrivatePageCount / 1MB, 1)
  }
}

$result = [pscustomobject]@{
  processCount = $tree.Count
  privateWorkingSetMB = [math]::Round($wsPrivate / 1MB, 1)
  privateBytesMB = [math]::Round($privateBytes / 1MB, 1)
  processes = $detail
}

if ($Json) { $result | ConvertTo-Json -Depth 4 } else { $result }
