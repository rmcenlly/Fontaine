<#
.SYNOPSIS
  End-to-end smoke test against the release build. Writes fixtures, launches Fontaine with
  FONTAINE_BENCH=smoke (the app runs src/lib/bench/smoke.ts and exits), then checks the in-app step
  results and the exact bytes each step left on disk. Exits 1 on any failure.

.EXAMPLE
  npx tauri build --no-bundle; pwsh scripts/test/smoke.ps1
#>
param(
  [string] $Exe = "$PSScriptRoot/../../src-tauri/target/release/fontaine.exe",
  [int] $TimeoutSeconds = 120
)

$ErrorActionPreference = 'Stop'
$Exe = (Resolve-Path $Exe).Path
$dir = Join-Path $env:TEMP "fontaine-smoke-$([guid]::NewGuid().ToString('N').Substring(0, 8))"
New-Item -ItemType Directory $dir | Out-Null

$utf8 = [Text.UTF8Encoding]::new($false)
$cp1252 = [Text.Encoding]::GetEncoding(1252)
function Write-Fixture([string] $name, [byte[]] $bytes) { [IO.File]::WriteAllBytes((Join-Path $dir $name), $bytes) }
function Bytes([string] $text, $enc = $utf8) { , $enc.GetBytes($text) }
function Hex([byte[]] $b) { ($b | ForEach-Object { $_.ToString('X2') }) -join ' ' }

# Fixtures ---------------------------------------------------------------------------------------
$cpText = "café crème brûlée`r`nà la carte, déjà vu, señor, naïveté, façade`r`nprix : 12 €`r`n"
Write-Fixture 'crlf.txt' (Bytes "one`r`ntwo`r`n")
Write-Fixture 'bom.txt' ([byte[]](0xEF, 0xBB, 0xBF) + (Bytes "with bom`n"))
Write-Fixture 'cp1252.txt' (Bytes $cpText $cp1252)
Write-Fixture 'lf.txt' (Bytes "a`nb`nc`n")
Write-Fixture 'to-utf16.txt' (Bytes "héllo`n")
Write-Fixture 'untouched.txt' (Bytes "leave me`r`nexactly`n")
Write-Fixture 'binary.bin' ([byte[]](0x00, 0x01, 0x02, 0xFF, 0x00, 0x10, 0x00, 0x00) * 64)
Write-Fixture 'external.txt' (Bytes "original`n")
Write-Fixture 'conflict.txt' (Bytes "original`n")
Write-Fixture 'external-new.txt' (Bytes "changed outside`n")
Write-Fixture 'replace-a.txt' (Bytes "one replace-me`n")
Write-Fixture 'replace-b.txt' (Bytes "replace-me and replace-me`r`n")
# M3: a source file for language detection, and a theme inside a VS Code extension folder (name and
# type from the manifest, an include, JSONC comments and trailing commas).
Write-Fixture 'sample.ts' (Bytes "export const answer: number = 42;`n")
New-Item -ItemType Directory (Join-Path $dir 'theme-ext/themes') | Out-Null
Write-Fixture 'theme-ext/package.json' (Bytes '{ "contributes": { "themes": [{ "label": "Smoke Paper", "uiTheme": "vs", "path": "./themes/paper.json" }] } }')
Write-Fixture 'theme-ext/themes/base.json' (Bytes '{ "colors": { "editor.background": "#fafafa", "editor.foreground": "#202020" } }')
Write-Fixture 'theme-ext/themes/paper.json' (Bytes ("// smoke theme`n" + '{ "include": "./base.json", "colors": { "editor.background": "#fffdf5", }, "tokenColors": [{ "scope": "comment", "settings": { "foreground": "#00aa00" } }] }'))
# M5: Markdown round-trip fixtures. Each must come back byte for byte after the app shows it live,
# split and as a preview (`<name>.out`, written the way Save writes).
$md = [ordered]@{}
$md['md-lists.md'] = Bytes ("# Lists`n`n* star one`n* star two  `n  continued after a hard break`n- dash one`n  - nested dash`n    1. ordered`n    2. second`n" +
  "- [ ] open task`n- [x] done task`n+ plus item`n`n10) paren ordered`n11) next")
$md['md-crlf-bom.md'] = [byte[]](0xEF, 0xBB, 0xBF) + (Bytes ("Setext title`r`n============`r`n`r`nSome *em*, __strong__, ~~strike~~ and ``code``.`r`n`r`n" +
  "``````ts`r`nconst a: number = 1;`r`n```````r`n`r`n| Col | Other |`r`n|-----|-------|`r`n| 1   | two   |`r`n"))
$md['md-tables.md'] = Bytes ("| a | b | c |`n|:--|:-:|--:|`n| 1 |`n| x \| y | ``p|q`` | 3 | extra |`n|  | empty |   |`n`nNot | a table`n`n" +
  "| single |`n|---|`n| row |`n")
$md['md-mixed.md'] = Bytes ("---`ntitle: Front matter`ntags: [a, b]`n---`n`n# Mixed bag`n`n> quote`n> > nested quote`n`n" +
  "Visit [the site](https://example.com `"Title`") or <https://example.org>, see [below](#mixed-bag) and [a file](md-lists.md).`n`n" +
  "![local](img/dot.png) and ![remote](https://example.com/x.png)`n`n<script>alert(1)</script>`n<img src=x onerror=alert(1)>`n[bad](javascript:alert(1))`n`n" +
  "***`n___`n`n\*not em\* and a tab`there, unicode: café, 日本語, emoji 🎉`n`n- [ ] a task in the mix`n`n" +
  "``````python`ndef f(x):`n    return x * 2`n```````n`n| k | v |`n|---|---|`n| a | b |`n`nFootnote ref[^1].`n`n[^1]: The note.`n")
$md['md-notrail.md'] = Bytes "first`r`n`r`n    indented code`r`nlast`t "
foreach ($k in $md.Keys) { Write-Fixture $k $md[$k] }
New-Item -ItemType Directory (Join-Path $dir 'img') | Out-Null
Write-Fixture 'img/dot.png' ([Convert]::FromBase64String('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='))

# M5b: an HTML page with inline and linked styles, a local image, a script and handlers.
New-Item -ItemType Directory (Join-Path $dir 'css') | Out-Null
& "$PSScriptRoot/../bench/make-pdf.ps1" -Out (Join-Path $dir 'doc.pdf') -Pages 3 | Out-Null
Write-Fixture 'css/page.css' (Bytes ".note { color: rgb(200, 0, 0); }`n")
Write-Fixture 'page.html' (Bytes ("<!doctype html>`n<html><head><title>Page</title><link rel=`"stylesheet`" href=`"css/page.css`">`n" +
  "<style>body { font-family: Georgia, serif; }</style>`n<script>window.pwned = true; document.title = 'pwned';</script></head>`n" +
  "<body onload=`"window.pwned = true`"><h1>Hello</h1><p class=`"note`" onclick=`"window.pwned = true`">Styled note</p>`n" +
  "<img src=`"img/dot.png`" alt=`"dot`"><form><input value=`"x`"><button>Go</button></form></body></html>`n"))

$untouchedMtime = (Get-Item (Join-Path $dir 'untouched.txt')).LastWriteTimeUtc

# M6: a repository with a bare remote, and a branch whose remote points nowhere.
$repo = Join-Path $dir 'repo'
$bare = Join-Path $dir 'remote.git'
function G([string[]] $a) { $o = & git @a 2>&1; if ($LASTEXITCODE) { throw "git $($a -join ' '): $o" } ; $o }
G @('init', '-q', '-b', 'main', $repo) | Out-Null
foreach ($kv in @('user.email=smoke@example.com', 'user.name=Smoke', 'core.autocrlf=false')) { $k, $v = $kv -split '=', 2; G @('-C', $repo, 'config', $k, $v) | Out-Null }
[IO.File]::WriteAllText((Join-Path $repo 'a.txt'), ((1..14 | ForEach-Object { @('one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen')[$_ - 1] }) -join "`n") + "`n")
[IO.File]::WriteAllText((Join-Path $repo 'b.txt'), "keep`n")
G @('-C', $repo, 'add', '.') | Out-Null
G @('-C', $repo, 'commit', '-q', '-m', 'init') | Out-Null
G @('init', '-q', '--bare', $bare) | Out-Null
G @('-C', $repo, 'remote', 'add', 'origin', $bare) | Out-Null
G @('-C', $repo, 'push', '-q', '-u', 'origin', 'main') | Out-Null
G @('-C', $repo, 'branch', 'broken') | Out-Null
G @('-C', $repo, 'remote', 'add', 'nowhere', (Join-Path $dir 'missing-remote.git')) | Out-Null
G @('-C', $repo, 'config', 'branch.broken.remote', 'nowhere') | Out-Null
G @('-C', $repo, 'config', 'branch.broken.merge', 'refs/heads/broken') | Out-Null
# An HTTP remote that always answers 401, with the credential helper cleared for this repository
# (an empty value resets the list, so Credential Manager never opens): git fails as it does for a
# missing or rejected credential, and the app must say so readably.
$authListener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$authListener.Start()
$authPort = $authListener.LocalEndpoint.Port
$authListener.Stop()
$authJob = Start-ThreadJob -ArgumentList $authPort -ScriptBlock {
  param($port)
  $l = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $port)
  $l.Start()
  try {
    while ($true) {
      # Polled, so Stop-Job (which acts between statements) can end the loop.
      $t = $l.AcceptTcpClientAsync()
      while (-not $t.Wait(250)) {}
      $c = $t.Result
      try {
        $s = $c.GetStream()
        $buf = [byte[]]::new(8192)
        [void]$s.Read($buf, 0, $buf.Length)
        $r = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 401 Unauthorized`r`nWWW-Authenticate: Basic realm=`"smoke`"`r`nContent-Length: 0`r`nConnection: close`r`n`r`n")
        $s.Write($r, 0, $r.Length)
      } catch {} finally { $c.Close() }
    }
  } finally { $l.Stop() }
}
G @('-C', $repo, 'config', 'credential.helper', '') | Out-Null
G @('-C', $repo, 'branch', 'locked') | Out-Null
G @('-C', $repo, 'remote', 'add', 'locked', "http://127.0.0.1:$authPort/repo.git") | Out-Null
G @('-C', $repo, 'config', 'branch.locked.remote', 'locked') | Out-Null
G @('-C', $repo, 'config', 'branch.locked.merge', 'refs/heads/locked') | Out-Null

# Run --------------------------------------------------------------------------------------------
$out = Join-Path $dir 'report.json'
$psi = New-Object System.Diagnostics.ProcessStartInfo $Exe
$psi.UseShellExecute = $false
$psi.Environment['FONTAINE_BENCH'] = 'smoke'
$psi.Environment['FONTAINE_BENCH_OUT'] = $out
$psi.Environment['FONTAINE_BENCH_WORKSPACE'] = $dir
$psi.Environment['FONTAINE_DATA_DIR'] = Join-Path $dir 'profile'
$proc = [System.Diagnostics.Process]::Start($psi)
$finished = $proc.WaitForExit($TimeoutSeconds * 1000)
Stop-Job $authJob; Remove-Job $authJob -Force
if (-not $finished) {
  & taskkill /PID $proc.Id /T /F *> $null
  throw "Fontaine did not finish the smoke run within $TimeoutSeconds s"
}
if (-not (Test-Path $out)) { throw "No report written (exit code $($proc.ExitCode))" }
$report = Get-Content $out -Raw | ConvertFrom-Json

# Verify -----------------------------------------------------------------------------------------
$results = [System.Collections.Generic.List[object]]::new()
function Add-Result([string] $name, [bool] $ok, [string] $detail = '') { $results.Add([pscustomobject]@{ Check = $name; Pass = $ok; Detail = $detail }) }

if ($report.error) { Add-Result 'app run' $false $report.error }
foreach ($s in $report.steps) { Add-Result "app: $($s.name)" ([bool]$s.ok) "$($s.detail)" }

# The terminal the app left open must not outlive it (a kill-on-close job ends shells at exit).
Start-Sleep -Milliseconds 500
$left = @(Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $proc.Id -and $_.Name -in 'cmd.exe', 'pwsh.exe', 'powershell.exe', 'conhost.exe', 'OpenConsole.exe' })
Add-Result 'terminal: no shell outlives the app' ($left.Count -eq 0) (($left | ForEach-Object { "$($_.Name) $($_.ProcessId)" }) -join ', ')

function Expect-Bytes([string] $name, [byte[]] $expected) {
  $file = Join-Path $dir $name
  if (-not (Test-Path $file)) { Add-Result "disk: $name" $false 'missing'; return }
  $actual = [IO.File]::ReadAllBytes($file)
  $ok = ($actual.Length -eq $expected.Length) -and ($expected.Length -eq 0 -or -not (Compare-Object $actual $expected -SyncWindow 0))
  $detail = if ($ok) { '' } else { "expected $(Hex $expected[0..([math]::Min(40, $expected.Length) - 1)]) got $(Hex $actual[0..([math]::Min(40, $actual.Length) - 1)])" }
  Add-Result "disk: $name" $ok $detail
}

Expect-Bytes 'crlf.txt' (Bytes "one`r`ntwo`r`nthree`r`n")
Expect-Bytes 'bom.txt' ([byte[]](0xEF, 0xBB, 0xBF) + (Bytes "with bom`nmore`n"))
Expect-Bytes 'cp1252.txt' (Bytes "$($cpText)naïve`r`n" $cp1252)
# lf.txt had its EOL changed and saved, then was moved in the explorer.
Expect-Bytes 'made/lf-moved.txt' (Bytes "a`r`nb`r`nc`r`n")
Add-Result 'disk: lf.txt moved away' (-not (Test-Path (Join-Path $dir 'lf.txt')))
Expect-Bytes 'to-utf16.txt' ([byte[]](0xFF, 0xFE) + (Bytes "héllo`n" ([Text.UnicodeEncoding]::new($false, $false))))
Expect-Bytes 'untouched.txt' (Bytes "leave me`r`nexactly`n")
$m = (Get-Item (Join-Path $dir 'untouched.txt')).LastWriteTimeUtc
Add-Result 'disk: untouched.txt not rewritten' ($m -eq $untouchedMtime) "mtime $m vs $untouchedMtime"
Expect-Bytes 'conflict.txt' (Bytes "changed outside`n")
Expect-Bytes 'replace-a.txt' (Bytes "one done`n")
Expect-Bytes 'replace-b.txt' (Bytes "done and replace-me`r`n")
Expect-Bytes 'made/renamed.txt' ([byte[]]@())
Add-Result 'disk: binary.bin deleted' (-not (Test-Path (Join-Path $dir 'binary.bin')))
foreach ($k in $md.Keys) {
  Expect-Bytes "$k.out" $md[$k]
  Add-Result "disk: $k untouched" ((Compare-Object ([IO.File]::ReadAllBytes((Join-Path $dir $k))) $md[$k] -SyncWindow 0) -eq $null)
}

# M6: what git itself says happened.
$subject = (& git -C $repo log -1 --format=%s main 2>&1) -join ''
Add-Result 'git: commit on main' ($subject -eq 'smoke: staged hunk') $subject
$committed = (& git -C $repo show main:a.txt 2>&1) -join "`n"
Add-Result 'git: only the staged hunk committed' (($committed -cmatch 'TWO') -and ($committed -cnotmatch 'ELEVEN')) ''
$local = (& git -C $repo rev-parse main 2>&1) -join ''
$pushed = (& git -C $bare rev-parse main 2>&1) -join ''
Add-Result 'git: pushed to the remote' ($local -eq $pushed) "$local vs $pushed"
Add-Result 'git: branch created' ([bool](& git -C $repo rev-parse --verify -q smoke/feature 2>$null)) ''
Add-Result 'git: no stash left' (-not (& git -C $repo stash list 2>$null)) ''

$results | Format-Table -AutoSize -Wrap | Out-String -Width 200 | Write-Host
$failed = @($results | Where-Object { -not $_.Pass }).Count
if ($failed) {
  Write-Host "SMOKE FAILED: $failed of $($results.Count) checks. Fixtures kept in $dir"
  exit 1
}
Remove-Item -Recurse -Force $dir
Write-Host "SMOKE PASSED: $($results.Count) checks"
