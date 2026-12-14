$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Disposable runner required' }
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @'
using System.Runtime.InteropServices;
public static class PointerKeys {
  [DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, uint extra);
}
'@
Start-Process notepad.exe -ArgumentList "Agenda.txt" -WindowStyle Maximized
Start-Sleep -Seconds 2
$screen = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$image = [System.Drawing.Bitmap]::new($screen.Width, $screen.Height)
$graphics = [System.Drawing.Graphics]::FromImage($image)
$clock = [Diagnostics.Stopwatch]::StartNew()
$held = $false
try {
  New-Item -ItemType Directory -Path frames | Out-Null
  while ($clock.Elapsed.TotalSeconds -lt 24 -and !(Test-Path stop)) {
    if ($clock.ElapsedMilliseconds -gt 1000 -and !(Test-Path ready)) {
      New-Item -ItemType File -Path ready | Out-Null
      [PointerKeys]::keybd_event(0xA5, 0x38, 1, 0)
      $held = $true
    }
    if ($held -and ((Test-Path release) -or $clock.Elapsed.TotalSeconds -gt 13)) {
      [PointerKeys]::keybd_event(0xA5, 0x38, 3, 0)
      $held = $false
    }
    $graphics.CopyFromScreen($screen.Location, [System.Drawing.Point]::Empty, $screen.Size)
    $image.Save((Join-Path $PWD ("frames/{0:D6}.jpg" -f $clock.ElapsedMilliseconds)), [System.Drawing.Imaging.ImageFormat]::Jpeg)
    Start-Sleep -Milliseconds 40
  }
} finally {
  if ($held) { [PointerKeys]::keybd_event(0xA5, 0x38, 3, 0) }
  $graphics.Dispose()
  $image.Dispose()
}
