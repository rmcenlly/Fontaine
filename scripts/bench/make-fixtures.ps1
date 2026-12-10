<#
.SYNOPSIS
  Creates deterministic benchmark fixtures (idempotent):
  - large-10mb.txt: a 10 MB text file.
  - workspace-50k/: 50,000 source-like files in a git repo with a .gitignore, plus 5,000 ignored
    files under node_modules/ that every scan must skip. A handful of files contain the rare token
    `fontaineNeedle`, so Inquire has both rare and very common queries to time.
#>
param([string] $Root = "$env:TEMP/fontaine-bench")

New-Item -ItemType Directory -Force $Root | Out-Null
$utf8 = New-Object System.Text.UTF8Encoding $false

$large = Join-Path $Root 'large-10mb.txt'
if (-not (Test-Path $large) -or (Get-Item $large).Length -lt 10MB) {
  $sb = New-Object System.Text.StringBuilder (10MB + 200)
  $i = 0
  while ($sb.Length -lt 10MB) {
    [void]$sb.Append(("{0:D7}  The quick brown fox jumps over the lazy dog; lorem ipsum dolor sit amet, consectetur.`n" -f $i))
    $i++
  }
  [System.IO.File]::WriteAllText($large, $sb.ToString(), $utf8)
}

$ws = Join-Path $Root 'workspace-50k'
$marker = Join-Path $Root 'workspace-50k.complete'
if (-not (Test-Path $marker)) {
  if (Test-Path $ws) { Remove-Item -Recurse -Force $ws }
  New-Item -ItemType Directory $ws | Out-Null
  [System.IO.File]::WriteAllText((Join-Path $ws '.gitignore'), "node_modules/`ndist/`n*.log`n", $utf8)
  $n = 0
  for ($p = 0; $p -lt 50; $p++) {
    for ($d = 0; $d -lt 20; $d++) {
      $dir = Join-Path $ws ("packages/pkg{0:D2}/src/module{1:D2}" -f $p, $d)
      [void][System.IO.Directory]::CreateDirectory($dir)
      for ($f = 0; $f -lt 50; $f++) {
        $needle = if ($n % 2500 -eq 7) { "`n// fontaineNeedle: rare marker for the Inquire benchmark`n" } else { '' }
        $body = @"
import { helper$($f % 7) } from "../shared/helper$($f % 7)";

/** Module ${p}/${d}/${f}: generated fixture for the Fontaine benchmark. */
export function compute$f(input: number): number {
  const scaled = input * $($f + 1);
  return helper$($f % 7)(scaled) + $n;
}
$needle
export const LABEL_$f = "pkg$p module$d file$f";
"@
        [System.IO.File]::WriteAllText((Join-Path $dir ("file{0:D2}.ts" -f $f)), $body, $utf8)
        $n++
      }
    }
  }
  for ($i = 0; $i -lt 5000; $i++) {
    $dir = Join-Path $ws ("node_modules/dep{0:D3}" -f ($i % 100))
    [void][System.IO.Directory]::CreateDirectory($dir)
    [System.IO.File]::WriteAllText((Join-Path $dir "index$i.js"), "module.exports = 'fontaineNeedle ignored $i';`n", $utf8)
  }
  & git -C $ws init -q 2>$null
  [System.IO.File]::WriteAllText($marker, "$n files`n", $utf8)
}

Get-Item $large
Get-Item $ws
