# The Tauri app's update, run on a Windows machine (docs/adr/doug-0104-desktop-electron.md, "Self-update"): the released
# Tauri app is installed, given data and a login entry and started; then the new installer runs with exactly the
# arguments tauri-plugin-updater gives an NSIS installer (`/P /UPDATE /R /ARGS`, plus the app's own arguments after
# /ARGS). What must hold afterwards: the new app is installed and running (and still is 20 s later), the old folder, its
# processes and its uninstall entry are gone, there is one TALOS entry in Apps, the login entry and the shortcut start
# the new app, and the person's data is where it was.
param(
  [Parameter(Mandatory)][string]$NewSetup,
  [string]$ElectronSetup = "",
  [string]$OldVersion = "0.8.19",
  # The released installer's digest (`/api/desktop/latest`, the release's own `.sha256`): the server has no file for it.
  [string]$OldSha256 = "8e94f001e5e47cef00612be320b3d64ea79f1698a2e209fe8cec0f342cf559c3",
  # Where the old app is installed (a folder with letters outside ASCII, in the second variant of the job).
  [string]$OldDir = "",
  [string]$UpdaterArgs = "/P /UPDATE /R /ARGS"
)
$ErrorActionPreference = "Stop"
$work = Join-Path ([IO.Path]::GetTempPath()) "bridge-check"
New-Item -ItemType Directory -Force $work | Out-Null
function Fail($m) { Write-Host "::error::$m"; exit 1 }
function Entries { Get-ChildItem "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall" | Where-Object { (Get-ItemProperty $_.PSPath).DisplayName -like "TALOS*" } }

# The released app, as a person has it.
$base = "https://talos.app/api/desktop/download/$OldVersion/TALOS_${OldVersion}_x64-setup.exe"
$old = Join-Path $work "old-setup.exe"
if ($env:BRIDGE_INSTALLER) {
  Copy-Item -LiteralPath $env:BRIDGE_INSTALLER -Destination $old -Force
} else {
  Invoke-WebRequest $base -OutFile $old
}
if ((Get-FileHash $old -Algorithm SHA256).Hash.ToLower() -ne $OldSha256) { Fail "the released installer's checksum differs" }
$flags = @("/S"); if ($OldDir) { $flags += "/D=$OldDir" }
Start-Process $old -ArgumentList $flags -Wait
$key = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\TALOS"
if (-not (Test-Path $key)) { Fail "the old app did not install (no uninstall entry)" }
$oldDirNow = (Get-ItemProperty $key).InstallLocation.Trim('"')
$oldExe = Join-Path $oldDirNow (Get-ItemProperty $key).MainBinaryName
if (-not (Test-Path $oldExe)) { Fail "the old app's exe is not at $oldExe" }
Write-Host "old app: $oldExe"

# What the person has: data, a login entry (the autostart plugin's), the app running.
$data = Join-Path $env:APPDATA "app.talos.desktop"
New-Item -ItemType Directory -Force $data | Out-Null
Set-Content (Join-Path $data "bridge-sentinel.txt") "keep"
Set-Content (Join-Path $data "servers.json") '{"current":"https://talos.app","servers":["https://talos.app"]}'
$agentes = Join-Path $HOME ".agentes"
New-Item -ItemType Directory -Force $agentes | Out-Null
Set-Content (Join-Path $agentes "bridge-sentinel.txt") "keep"
$run = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
# A fresh account has no Run key yet.
if (-not (Test-Path $run)) { New-Item -Path $run -Force | Out-Null }
Set-ItemProperty $run -Name TALOS -Value "`"$oldExe`" --autostart"
$oldProc = Start-Process $oldExe -PassThru
Start-Sleep 8
Write-Host "old app still running before the update: $(-not $oldProc.HasExited)"

# Which program opened the app's links before (the Tauri app wrote its own exe there, or nothing did).
function SchemeCommand($scheme) {
  $k = "HKCU:\Software\Classes\$scheme\shell\open\command"
  if (Test-Path $k) { return (Get-ItemProperty $k).'(default)' } else { return $null }
}
Write-Host "talos:// before the update: $(SchemeCommand 'talos')"

# The update.
$start = Get-Date
# Not -Wait: it waits for the whole tree, and the app the installer opens again is in it.
$setup = Start-Process $NewSetup -ArgumentList $UpdaterArgs -PassThru
if (-not $setup.WaitForExit(240000)) { Fail "the installer did not end in 4 minutes" }
Write-Host "installer took $([int]((Get-Date) - $start).TotalSeconds) s"

$newDir = Join-Path $env:LOCALAPPDATA "Programs\TALOS"
$newExe = Join-Path $newDir "TALOS.exe"
if (-not (Test-Path $newExe)) { Fail "the new app is not at $newExe" }
if (Test-Path $oldDirNow) { Fail "the old folder is still there: $oldDirNow" }
if ($oldProc -and -not $oldProc.HasExited) { Fail "the old app is still running" }
$entries = @(Entries)
if ($entries.Count -ne 1) { Fail "expected one TALOS entry in Apps, found $($entries.Count)" }
if ((Get-ItemProperty $entries[0].PSPath).UninstallString -notlike "*$newDir*") { Fail "the one entry is not the new app's" }
if ((Get-ItemProperty $run).TALOS -ne "`"$newExe`" --autostart") { Fail "the login entry is $((Get-ItemProperty $run).TALOS)" }
foreach ($file in @((Join-Path $data "bridge-sentinel.txt"), (Join-Path $agentes "bridge-sentinel.txt"), (Join-Path $data "servers.json"))) {
  if (-not (Test-Path $file)) { Fail "the person's data is gone: $file" }
}
$lnk = Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs\TALOS.lnk"
if (-not (Test-Path $lnk)) { Fail "no Start menu shortcut" }
$target = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk).TargetPath
if ($target -ne $newExe) { Fail "the shortcut points to $target" }

# The restart (/R): the new app opens by itself and stays up.
$deadline = (Get-Date).AddSeconds(60)
while (-not (Get-Process TALOS -ErrorAction SilentlyContinue) -and (Get-Date) -lt $deadline) { Start-Sleep 1 }
if (-not (Get-Process TALOS -ErrorAction SilentlyContinue)) { Fail "the new app did not open after the update" }
Start-Sleep 20
$running = @(Get-Process TALOS -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $newExe })
if ($running.Count -eq 0) { Fail "the new app ended within 20 s" }
Write-Host "ok: the new app runs from $newExe, the old install ($oldDirNow) is gone"

# The app's links open the new app: a connector's sign-in comes back from the browser through `talos://` (the
# installer and the app both write the keys; electron-builder's NSIS never did, so the browser had nothing to open).
foreach ($scheme in @("talos", "agenteschat")) {
  $command = SchemeCommand $scheme
  Write-Host "${scheme}:// after the update: $command"
  if ($command -ne "`"$newExe`" `"%1`"") { Fail "${scheme}:// opens $command, not the new app" }
  if ($null -eq (Get-ItemProperty "HKCU:\Software\Classes\$scheme").'URL Protocol') { Fail "${scheme} has no URL Protocol value" }
}
# And the system really opens it with one: the app closed, a link starts it.
Get-Process | Where-Object { $_.Path -like "$newDir*" } | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep 3
Start-Process "talos://open"
$deadline = (Get-Date).AddSeconds(60)
while (-not (Get-Process TALOS -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $newExe }) -and (Get-Date) -lt $deadline) { Start-Sleep 1 }
if (-not (Get-Process TALOS -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $newExe })) { Fail "a talos:// link did not open the app" }
Write-Host "ok: a talos:// link opens $newExe"
Get-Process | Where-Object { $_.Path -like "$newDir*" } | Stop-Process -Force -ErrorAction SilentlyContinue
if ($ElectronSetup) {
  Start-Sleep 3
  $upgrade = Start-Process $ElectronSetup -ArgumentList "/S --updated" -PassThru
  if (-not $upgrade.WaitForExit(240000) -or $upgrade.ExitCode -ne 0) { Fail "Electron upgrade failed" }
  $installed = (Get-Item $newExe).VersionInfo.ProductVersion
  if ($installed -notin @($env:VERSION, "${env:VERSION}.0")) { Fail "installed Electron $installed, expected $env:VERSION" }
  foreach ($folder in @($data, $agentes)) {
    if ((Get-Content (Join-Path $folder "bridge-sentinel.txt")) -ne "keep") { Fail "the Electron upgrade lost data" }
  }
  Start-Process $newExe
  Start-Sleep 20
  if (-not (Get-Process TALOS -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $newExe })) { Fail "upgraded app did not stay open" }
  Write-Host "ok: Electron $env:VERSION opened after the signed handoff, data intact"
}
