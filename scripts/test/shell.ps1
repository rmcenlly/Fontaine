<#
.SYNOPSIS
  Checks Explorer integration end to end: installs the NSIS build silently (per user), checks the
  context-menu registration, opens files and a folder the way Explorer does against a running
  Fontaine and checks they land as tabs in that window (single instance), then uninstalls and
  checks every key, file and package registration is gone.

  Two modes, decided by what the installer did:
  - Package (Windows 11 with the package certificate trusted): the sparse package is registered
    against the install folder and the classic file and folder verbs are absent. Files and the
    folder are opened by activating the real handler (fontaine_shell.dll) through COM, as Explorer
    does, and calling IExplorerCommand::Invoke with a shell item array.
  - Classic (anything else): the registry verbs are present and their exact command lines are run.
  -RequirePackage fails the run if the installer fell back to classic.
.NOTES
  Refuses to run if Fontaine is already installed or running, so it never replaces or removes the
  user's own copy and never hands a test file to the user's window. Uses a throwaway profile.
.EXAMPLE
  pwsh scripts/test/shell.ps1
#>
param([int] $TimeoutSeconds = 30, [switch] $RequirePackage)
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
$packageName = "Fontaine.ExplorerMenu"
$clsid = "14B43902-DD81-4BF1-9A63-87ABF9791877"
if (Get-AppxPackage -Name $packageName) { throw "Leftover $packageName package registration from an earlier run." }

# Explorer's side of the handler: activate the CLSID (out of process, in the package's COM
# surrogate) and call IExplorerCommand with a shell item array, as the context menu does.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[ComImport, Guid("a08ce4d0-fa25-44ab-b57c-c7b1c323e0b9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IExplorerCommandTest {
  [PreserveSig] int GetTitle(IntPtr items, out IntPtr name);
  [PreserveSig] int GetIcon(IntPtr items, out IntPtr icon);
  [PreserveSig] int GetToolTip(IntPtr items, out IntPtr tip);
  [PreserveSig] int GetCanonicalName(out Guid name);
  [PreserveSig] int GetState(IntPtr items, int okToBeSlow, out uint state);
  [PreserveSig] int Invoke(IntPtr items, IntPtr bindCtx);
  [PreserveSig] int GetFlags(out uint flags);
  [PreserveSig] int EnumSubCommands(out IntPtr e);
}
public static class FontaineShellTest {
  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string path, IntPtr bc, ref Guid riid, out IntPtr item);
  [DllImport("shell32.dll", PreserveSig = false)]
  static extern void SHCreateShellItemArrayFromIDLists(uint count, IntPtr[] pidls, out IntPtr array);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
  static extern IntPtr ILCreateFromPathW(string path);
  [DllImport("shell32.dll")]
  static extern void ILFree(IntPtr pidl);

  static IExplorerCommandTest Create(string clsid) {
    return (IExplorerCommandTest)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid(clsid), true));
  }
  static IntPtr Items(string[] paths) {
    var pidls = new IntPtr[paths.Length];
    for (int i = 0; i < paths.Length; i++) {
      pidls[i] = ILCreateFromPathW(paths[i]);
      if (pidls[i] == IntPtr.Zero) throw new ArgumentException("no shell item for " + paths[i]);
    }
    IntPtr array;
    try { SHCreateShellItemArrayFromIDLists((uint)paths.Length, pidls, out array); }
    finally { foreach (var p in pidls) ILFree(p); }
    return array;
  }
  // icon: false for GetTitle, true for GetIcon (the handler builds it from the folder it was
  // loaded from, so it shows which fontaine.exe the menu will start).
  public static string Text(string clsid, string path, bool icon) {
    var cmd = Create(clsid);
    IntPtr items = Items(new[] { path }), s;
    try {
      Marshal.ThrowExceptionForHR(icon ? cmd.GetIcon(items, out s) : cmd.GetTitle(items, out s));
      string r = Marshal.PtrToStringUni(s);
      Marshal.FreeCoTaskMem(s);
      return r;
    } finally { Marshal.Release(items); }
  }
  public static void Invoke(string clsid, string[] paths) {
    var cmd = Create(clsid);
    IntPtr items = Items(paths);
    try { Marshal.ThrowExceptionForHR(cmd.Invoke(items, IntPtr.Zero)); }
    finally { Marshal.Release(items); }
  }
}
'@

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

  # Registration --------------------------------------------------------------------------------
  $package = Get-AppxPackage -Name $packageName
  $usePackage = [bool]$package
  if ($RequirePackage) { Add-Result "package registered (required)" $usePackage }
  if ($usePackage) {
    # A sparse package's InstallLocation is its manifest's copy under WindowsApps; the handler
    # itself tells us which folder it was loaded from.
    Add-Result "handler DLL installed" (Test-Path (Join-Path $installDir "fontaine_shell.dll"))
    $icon = try { [FontaineShellTest]::Text($clsid, $work, $true) } catch { "error: $($_.Exception.Message)" }
    Add-Result "handler loads from the install folder" ($icon -eq "$exe,0") $icon
    Add-Result "no classic file verb" (-not (Test-Path -LiteralPath "$classes\*\shell\Fontaine"))
    Add-Result "no classic folder verbs" (-not (Test-Path -LiteralPath "$classes\Directory\shell\Fontaine") -and -not (Test-Path -LiteralPath "$classes\Directory\Background\shell\Fontaine"))
    $title = try { [FontaineShellTest]::Text($clsid, $work, $false) } catch { "error: $($_.Exception.Message)" }
    Add-Result "handler title" ($title -eq "Open in Fontaine") $title
  } else {
    $fileCmd = Command-Of "$classes\*\shell\Fontaine"
    Add-Result "file verb" ($fileCmd -eq "`"$exe`" `"%1`"") $fileCmd
    Add-Result "file verb label" ((Get-ItemProperty -LiteralPath "$classes\*\shell\Fontaine").'(default)' -eq "Open with Fontaine")
    Add-Result "folder verb" ((Command-Of "$classes\Directory\shell\Fontaine") -eq "`"$exe`" `"%V`"")
    Add-Result "folder background verb" ((Command-Of "$classes\Directory\Background\shell\Fontaine") -eq "`"$exe`" `"%V`"")
  }
  Add-Result "Open with entry" ((Command-Of "$classes\Applications\fontaine.exe\shell\open") -eq "`"$exe`" `"%1`"")
  $types = (Get-Item -LiteralPath "$classes\Applications\fontaine.exe\SupportedTypes").Property
  Add-Result "Open with types" ($types -contains ".md" -and $types -contains ".txt") "$($types.Count) types"

  $files = 1..5 | ForEach-Object { $f = Join-Path $work "picked $_.txt"; [IO.File]::WriteAllText($f, "file $_`n"); $f }
  $env:FONTAINE_DATA_DIR = $profileDir
  $env:FONTAINE_SINGLE_INSTANCE = "1"
  $deadline = (Get-Date).AddSeconds($TimeoutSeconds)
  function Wait-Window($proc) {
    while ($proc -and -not $proc.MainWindowHandle -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200; $proc.Refresh() }
    [bool]($proc -and $proc.MainWindowHandle)
  }
  # Every launch but the window's must hand over and exit: wait until only the window is left.
  function Wait-HandOff {
    $until = (Get-Date).AddSeconds(10)
    do { Start-Sleep -Milliseconds 300; $n = @(Get-Process fontaine -ErrorAction SilentlyContinue).Count } while ($n -gt 1 -and (Get-Date) -lt $until)
    $n
  }

  if ($usePackage) {
    # Single instance via the handler ---------------------------------------------------------
    # The handler's launches come from the COM surrogate and don't inherit this test's throwaway
    # profile, so the window is started here first; theirs only hand over (single instance keys on
    # the app, not the profile) and exit.
    $first = Start-Process $exe -PassThru
    Add-Result "window shown" (Wait-Window $first)
    Start-Sleep -Seconds 2
    # Four files selected together: Explorer makes one Invoke with all four, so one launch.
    $err = try { [FontaineShellTest]::Invoke($clsid, [string[]]$files[0..3]); '' } catch { $_.Exception.Message }
    $n = Wait-HandOff
    Add-Result "handler: 4 files hand over in one launch" (-not $err -and $n -eq 1) "$err $n running"
    $err = try { [FontaineShellTest]::Invoke($clsid, [string[]]@($files[4])); '' } catch { $_.Exception.Message }
    $n = Wait-HandOff
    Add-Result "handler: later file hands over" (-not $err -and $n -eq 1) "$err $n running"
    $err = try { [FontaineShellTest]::Invoke($clsid, [string[]]@($work.TrimEnd('\'))); '' } catch { $_.Exception.Message }
    $n = Wait-HandOff
    Add-Result "handler: folder hands over" (-not $err -and $n -eq 1) "$err $n running"
  } else {
    # Single instance via Explorer's command line ---------------------------------------------
    # Exactly what Explorer runs for a right-clicked file.
    function Start-Explorer([string] $file) {
      $exePart, $argPart = $fileCmd.Replace("%1", $file) -split '"\s+', 2
      Start-Process $exePart.Trim('"') -ArgumentList $argPart -PassThru
    }
    # Four files selected and opened together: Explorer starts four processes at once. The first
    # becomes the window; the others hand over while its webview is still loading.
    $burst = $files[0..3] | ForEach-Object { Start-Explorer $_ }
    do { Start-Sleep -Milliseconds 300; $alive = @($burst | Where-Object { -not $_.HasExited }) } while ($alive.Count -gt 1 -and (Get-Date) -lt $deadline)
    Add-Result "burst: all but one process exit" ($alive.Count -eq 1) "$($alive.Count) still running"
    $first = $alive[0]
    Add-Result "window shown" (Wait-Window $first)
    Start-Sleep -Seconds 2
    # One more, once the window is up (the everyday case).
    $late = Start-Explorer $files[4]
    Add-Result "later launch hands over and exits" ($late.WaitForExit(10000)) "exit $($late.ExitCode)"
    # "Open folder in Fontaine" on a folder: the window opens it as its workspace.
    $folderCmd = (Command-Of "$classes\Directory\shell\Fontaine").Replace("%V", $work.TrimEnd('\'))
    $exePart, $argPart = $folderCmd -split '"\s+', 2
    $folderLaunch = Start-Process $exePart.Trim('"') -ArgumentList $argPart -PassThru
    Add-Result "folder launch hands over and exits" ($folderLaunch.WaitForExit(10000)) "exit $($folderLaunch.ExitCode)"
  }
  Start-Sleep -Seconds 1
  $running = @(Get-Process fontaine -ErrorAction SilentlyContinue)
  Add-Result "one Fontaine process" ($running.Count -eq 1) "$($running.Count) running"
  # Close the window normally: Fontaine saves its open tabs to the profile on the way out.
  if ($first) {
    $null = $first.CloseMainWindow()
    if (-not $first.WaitForExit(10000)) { Stop-Process -Id $first.Id -Force }
  }
  # Tabs and the workspace live in the active session (M4), the most recently written one.
  $sessionFile = Get-ChildItem (Join-Path $profileDir "sessions") -Filter "*.json" -ErrorAction SilentlyContinue | Sort-Object LastWriteTime | Select-Object -Last 1
  $state = if ($sessionFile) { Get-Content $sessionFile.FullName -Raw | ConvertFrom-Json }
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
  Add-Result "removed: package registration" (-not (Get-AppxPackage -Name $packageName))
  Add-Result "removed: install folder" (-not ($installDir -and (Test-Path (Join-Path $installDir "fontaine.exe")))) "$installDir"
  Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
}

$results | Format-Table -AutoSize -Wrap | Out-String -Width 200 | Write-Host
$failed = @($results | Where-Object { -not $_.Pass }).Count
if ($failed) { Write-Host "SHELL FAILED: $failed of $($results.Count) checks"; exit 1 }
Write-Host "SHELL PASSED: $($results.Count) checks"
