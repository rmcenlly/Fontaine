<#
.SYNOPSIS
  Screenshots the main window of a running process (dev aid for visual review).
.EXAMPLE
  pwsh scripts/dev/shot.ps1 -ProcessName fontaine -Out .impeccable/review/m1-dark.png
#>
param(
  [string] $ProcessName = "fontaine",
  # Capture this process only (a test instance), not whichever Fontaine window is largest.
  [int] $ProcessId = 0,
  [Parameter(Mandatory)] [string] $Out
)

Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class Win {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  // The largest visible top-level window of the given processes. MainWindowHandle can name a
  // small helper window (WebView2 and Tao create several), which gives an 18x18 capture.
  public static IntPtr Largest(HashSet<uint> pids) {
    IntPtr best = IntPtr.Zero; long area = 0;
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!pids.Contains(pid) || !IsWindowVisible(h)) return true;
      RECT r; GetWindowRect(h, out r);
      long a = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
      if (a > area) { area = a; best = h; }
      return true;
    }, IntPtr.Zero);
    return best;
  }
}
"@
[Win]::SetProcessDPIAware() | Out-Null
$pids = [System.Collections.Generic.HashSet[uint32]]::new()
$procs = if ($ProcessId) { Get-Process -Id $ProcessId -ErrorAction Stop } else { Get-Process $ProcessName -ErrorAction Stop }
$procs | ForEach-Object { [void]$pids.Add([uint32]$_.Id) }
$h = [Win]::Largest($pids)
if ($h -eq [IntPtr]::Zero) { throw "No visible window for $ProcessName" }
# PrintWindow captures the window without bringing it to the front, so typing meant for
# another app can't land in Fontaine. 2 = PW_RENDERFULLCONTENT (needed for WebView2).
$r = New-Object Win+RECT
[Win]::GetWindowRect($h, [ref]$r) | Out-Null
$w = $r.Right - $r.Left; $hgt = $r.Bottom - $r.Top
$bmp = New-Object System.Drawing.Bitmap $w, $hgt
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
[Win]::PrintWindow($h, $hdc, 2) | Out-Null
$g.ReleaseHdc($hdc)
New-Item -ItemType Directory -Force (Split-Path $Out) | Out-Null
$bmp.Save((Join-Path (Get-Location) $Out), [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
"$Out ${w}x$hgt"
