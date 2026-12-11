<#
.SYNOPSIS
  Trusts (or stops trusting) Fontaine's self-signed package certificate on this machine.

.DESCRIPTION
  Windows installs a signed package only if its certificate chains to a machine-trusted root or is
  itself in LocalMachine\TrustedPeople. This adds the certificate scripts/shell/package.ps1 signed
  with to LocalMachine\TrustedPeople. Run it once per machine; it asks for elevation (UAC).

  Scope of the trust: TrustedPeople trusts this one certificate as a package and code signer. It is
  not a root, so it can't vouch for any other certificate, and only the private key in your
  CurrentUser\My store can sign with it.

  -Remove takes it out of TrustedPeople again (and, with -DeleteKey, deletes the signing
  certificate and its private key from CurrentUser\My).

.EXAMPLE
  npm run shell:trust
  pwsh scripts/shell/trust.ps1 -Remove -DeleteKey
#>
param([switch] $Remove, [switch] $DeleteKey, [string] $Thumbprint, [string] $Elevated)

$ErrorActionPreference = 'Stop'
$subject = 'CN=Fontaine'

if (-not $Thumbprint) {
  $cert = Get-ChildItem Cert:\CurrentUser\My -CodeSigningCert | Where-Object Subject -eq $subject |
    Sort-Object NotAfter -Descending | Select-Object -First 1
  if (-not $cert -and -not $Remove) { throw "No '$subject' signing certificate in CurrentUser\My. Run npm run shell:package first." }
  $Thumbprint = $cert.Thumbprint
}

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator)

if (-not $Elevated) {
  # The elevated half only touches LocalMachine; the private key stays with this user.
  $cer = Join-Path $env:TEMP "fontaine-explorer-$Thumbprint.cer"
  if (-not $Remove) { Export-Certificate -Cert "Cert:\CurrentUser\My\$Thumbprint" -FilePath $cer -Type CERT | Out-Null }
  $argv = @('-NoProfile', '-File', "`"$PSCommandPath`"", '-Thumbprint', $Thumbprint, '-Elevated', "`"$cer`"")
  if ($Remove) { $argv += '-Remove' }
  $verb = if ($admin) { @{} } else { @{ Verb = 'RunAs' } }
  $p = Start-Process pwsh @verb -Wait -PassThru -WindowStyle Hidden -ArgumentList $argv
  Remove-Item $cer -ErrorAction SilentlyContinue
  if ($p.ExitCode) { throw "Elevated step failed ($($p.ExitCode))." }
  if ($Remove -and $DeleteKey -and (Test-Path "Cert:\CurrentUser\My\$Thumbprint")) {
    Remove-Item "Cert:\CurrentUser\My\$Thumbprint" -DeleteKey
    Write-Host "Deleted the signing certificate and its key from CurrentUser\My."
  }
  $state = if (Test-Path "Cert:\LocalMachine\TrustedPeople\$Thumbprint") { 'trusted' } else { 'not trusted' }
  Write-Host "Certificate $Thumbprint is $state on this machine."
  return
}

# Elevated.
if ($Remove) {
  if (Test-Path "Cert:\LocalMachine\TrustedPeople\$Thumbprint") { Remove-Item "Cert:\LocalMachine\TrustedPeople\$Thumbprint" }
} else {
  Import-Certificate -FilePath $Elevated -CertStoreLocation Cert:\LocalMachine\TrustedPeople | Out-Null
}
