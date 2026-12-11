<#
.SYNOPSIS
  Builds Fontaine's Windows 11 context-menu handler and its signed sparse package.

.DESCRIPTION
  Writes to src-tauri/target/shell-package/out:
    fontaine_shell.dll        the IExplorerCommand handler (src-tauri/shell-ext)
    fontaine-explorer.msix    the sparse package (src-tauri/windows/package), signed
    fontaine-explorer.cer     the signing certificate's public half, for trusting it
  The installer ships all three (bundle.resources in tauri.windows.conf.json) and registers the
  package.

  Signing uses the code-signing certificate with subject "CN=Fontaine" in CurrentUser\My. If there
  isn't one, a self-signed one is created there. Creating it changes no trust: until the .cer is in
  LocalMachine\TrustedPeople (scripts/shell/trust.ps1, as admin), Windows refuses the package and
  the installer falls back to the classic "Show more options" entries.

  If FONTAINE_SIGNING_PFX is set (a base64 PFX for CN=Fontaine, with FONTAINE_SIGNING_PFX_PASSWORD),
  that certificate is imported into CurrentUser\My first and used; CI builds set it.

  Runs from the Tauri build (beforeBuildCommand / beforeDevCommand).
#>
param([switch] $NoSign)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../..").Path
$tauri = Join-Path $root 'src-tauri'
$stage = Join-Path $tauri 'target/shell-package/stage'
$out = Join-Path $tauri 'target/shell-package/out'
$subject = 'CN=Fontaine'

function Find-SdkTool([string] $name) {
  $kits = 'C:\Program Files (x86)\Windows Kits\10\bin'
  $hit = Get-ChildItem $kits -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '^10\.' } | Sort-Object { [version]$_.Name } -Descending |
    ForEach-Object { Join-Path $_.FullName "x64\$name" } | Where-Object { Test-Path $_ } | Select-Object -First 1
  if (-not $hit) { throw "$name not found. Install the Windows 10/11 SDK (it ships makeappx and signtool)." }
  $hit
}

# 1. The handler DLL.
Push-Location (Join-Path $tauri 'shell-ext')
try {
  cargo build --release --quiet
  if ($LASTEXITCODE) { throw 'cargo build of shell-ext failed' }
} finally { Pop-Location }

Remove-Item $stage -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $stage, $out | Out-Null
Copy-Item (Join-Path $tauri 'shell-ext/target/release/fontaine_shell.dll') $out -Force

# 2. Stage the manifest (version from tauri.conf.json, four parts) and its logos.
$version = (Get-Content (Join-Path $tauri 'tauri.conf.json') -Raw | ConvertFrom-Json).version
$v = [version]($version -replace '[-+].*$')
$v4 = "$($v.Major).$($v.Minor).$([math]::Max($v.Build, 0)).0"
$manifest = (Get-Content (Join-Path $tauri 'windows/package/AppxManifest.xml') -Raw).Replace('@VERSION@', $v4)
Set-Content -LiteralPath (Join-Path $stage 'AppxManifest.xml') -Value $manifest -Encoding utf8NoBOM
foreach ($logo in 'StoreLogo.png', 'Square150x150Logo.png', 'Square44x44Logo.png') {
  Copy-Item (Join-Path $tauri "icons/$logo") $stage
}

# 3. Pack. /nv: the manifest names fontaine.exe and the DLL, which live in the install folder, not
# in the package.
$msix = Join-Path $out 'fontaine-explorer.msix'
& (Find-SdkTool 'makeappx.exe') pack /o /nv /d $stage /p $msix | Out-Null
if ($LASTEXITCODE) { throw 'makeappx pack failed' }
if ($NoSign) { Write-Host "Packed (unsigned): $msix"; return }

# 4. Sign.
# CI passes a fixed certificate (a PFX, base64) so every build is signed by the same one and a
# machine that trusted it once keeps trusting new builds. See README.md, "Signing builds in CI".
if ($env:FONTAINE_SIGNING_PFX) {
  $pfx = Join-Path ([IO.Path]::GetTempPath()) "fontaine-signing-$PID.pfx"
  try {
    [IO.File]::WriteAllBytes($pfx, [Convert]::FromBase64String($env:FONTAINE_SIGNING_PFX))
    $password = ConvertTo-SecureString ($env:FONTAINE_SIGNING_PFX_PASSWORD ?? '') -AsPlainText -Force
    $imported = Import-PfxCertificate -FilePath $pfx -Password $password -CertStoreLocation Cert:\CurrentUser\My
    if ($imported.Subject -ne $subject) { throw "FONTAINE_SIGNING_PFX is for '$($imported.Subject)', not '$subject' (the package manifest's Publisher)." }
  } finally { Remove-Item $pfx -ErrorAction SilentlyContinue }
}
$cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert |
  Where-Object { $_.Subject -eq $subject -and $_.NotAfter -gt (Get-Date).AddDays(1) } |
  Sort-Object NotAfter -Descending | Select-Object -First 1
if (-not $cert) {
  $cert = New-SelfSignedCertificate -Type Custom -Subject $subject -FriendlyName 'Fontaine package signing (self-signed)' `
    -KeyUsage DigitalSignature -KeyAlgorithm RSA -KeyLength 3072 -NotAfter (Get-Date).AddYears(5) `
    -CertStoreLocation Cert:\CurrentUser\My `
    -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.3', '2.5.29.19={text}')
  Write-Host "Created self-signed signing certificate $($cert.Thumbprint) in CurrentUser\My (not trusted yet)."
}
& (Find-SdkTool 'signtool.exe') sign /q /fd SHA256 /sha1 $cert.Thumbprint $msix
if ($LASTEXITCODE) { throw 'signtool sign failed' }
Export-Certificate -Cert $cert -FilePath (Join-Path $out 'fontaine-explorer.cer') -Type CERT | Out-Null
Write-Host "Packed and signed: $msix ($($cert.Thumbprint))"
