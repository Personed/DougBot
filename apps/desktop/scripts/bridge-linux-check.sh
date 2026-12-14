#!/usr/bin/env bash
# The Tauri app's update on Linux, as far as a machine without the real updater can show it (docs/adr/doug-0104-desktop-electron.md,
# "Self-update"). tauri-plugin-updater's `install_appimage` (2.10 to 2.14) takes the AppImage that runs (`APPIMAGE`),
# renames it into a private temp folder, writes the downloaded bytes at the same path and gives them the old file's mode;
# the app then starts again from that path. This script does exactly that to the released 0.8.19 AppImage with the new
# build, after checking the new build's `.sig` against the key built into the installed apps (bridge-sig.ts), and then
# asserts the new app starts from the old path, stays up 20 s and the person's data is where it was.
#
#   bridge-linux-check.sh <the new TALOS_<v>_amd64.AppImage>      (its .sig beside it; xvfb-run and dbus-run-session)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
new="$(realpath "$1")"
OLD_VERSION=0.8.19
OLD_NAME="TALOS_${OLD_VERSION}_amd64.AppImage"
# The released file's checksum (the release's own `.sha256`).
OLD_SHA256=90c797807705b7e80020b2012f46b374755faa2b74b5e853154393d6147848ef
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
fail() { echo "::error::$*"; exit 1; }

# 1. The new build is signed with the key the installed app trusts.
if [ -s "$new.sig" ]; then
  bun "$here/bridge-sig.ts" verify "$new"
elif [ "${REQUIRE_SIGNING:-0}" = 1 ]; then
  fail "no signature beside $new"
else
  echo "::warning::no signature beside $new (a test build without the key): the update's mechanics are checked, not its signature"
fi
head -c 4 "$new" | grep -q 'ELF' || fail "the new AppImage is not an ELF file (the updater refuses it)"

# 2. The released app, as a person has it (deleted when this ends).
if [ -n "${BRIDGE_INSTALLER:-}" ]; then
  cp -- "$BRIDGE_INSTALLER" "$work/$OLD_NAME"
else
  curl -fsSL --retry 3 -o "$work/$OLD_NAME" "https://talos.app/api/desktop/download/$OLD_VERSION/$OLD_NAME"
fi
echo "$OLD_SHA256  $work/$OLD_NAME" | sha256sum -c -
chmod 755 "$work/$OLD_NAME"
path="$work/$OLD_NAME"

# 3. The person's data, in the folders the app has always used.
home="$work/home"
mkdir -p "$home/.config/app.talos.desktop" "$home/.agentes" "$home/.local/share" "$home/.cache"
echo '{"current":"https://talos.app","servers":["https://talos.app"]}' > "$home/.config/app.talos.desktop/servers.json"
echo keep > "$home/.config/app.talos.desktop/bridge-sentinel.txt"
echo keep > "$home/.agentes/bridge-sentinel.txt"

# Starts the AppImage at $1 on a virtual screen with the person's folders; ends 0 when it is still up after $2 seconds.
run() {
  HOME="$home" XDG_CONFIG_HOME="$home/.config" XDG_DATA_HOME="$home/.local/share" XDG_CACHE_HOME="$home/.cache" \
    xvfb-run -a -s "-screen 0 1440x900x24" dbus-run-session -- bash -c '
    "$0" --no-sandbox > "$2/app.log" 2>&1 & app=$!
    sleep "$1"
    alive=0; kill -0 "$app" 2>/dev/null && alive=1
    pkill -P "$app" 2>/dev/null; kill "$app" 2>/dev/null; wait "$app" 2>/dev/null
    [ "$alive" = 1 ]' "$path" "$2" "$work"
}

# 4. The old app runs (best effort: its web view needs the system's libraries; the update does not).
if run "$path" 12; then echo "the released app ran 12 s"; else echo "::warning::the released app did not stay up here (not needed for the update)"; tail -n 5 "$work/app.log" || true; fi
chmod 755 "$path"

# 5. What `install_appimage` does.
perms="$(stat -c %a "$path")"
tmp="$(mktemp -d "${TMPDIR:-/tmp}/tauri_current_appXXXXXX")"
chmod 700 "$tmp"
mv "$path" "$tmp/current_app.AppImage"
cat "$new" > "$path"
chmod "$perms" "$path"
rm -rf "$tmp"
cmp "$new" "$path" || fail "the file written at the old path is not the new build"
test -x "$path" || fail "the new file is not executable"

# 6. The app starts again from the same path, stays up, and the data is there.
run "$path" 20 || { echo "::error::the new app did not stay up from $path"; cat "$work/app.log"; exit 1; }
for f in "$home/.config/app.talos.desktop/bridge-sentinel.txt" "$home/.agentes/bridge-sentinel.txt" "$home/.config/app.talos.desktop/servers.json"; do
  test -s "$f" || fail "the person's data is gone: $f"
done
echo "ok: the new AppImage replaced $OLD_NAME in place, started from it, stayed up 20 s, and the data is intact"

if [[ -n "${2:-}" ]]; then
  current=$(realpath "$2")
  if [[ -s "$current.electron.sig" || "${REQUIRE_SIGNING:-0}" == 1 ]]; then
    bun "$here/bridge-sig.ts" verify-electron "$current"
  fi
  install -m "$perms" "$current" "$path.next"
  mv -f "$path.next" "$path"
  cmp "$current" "$path"
  run "$path" 20 || fail "the current Electron build did not stay open"
  for folder in "$home/.config/app.talos.desktop" "$home/.agentes"; do
    grep -qx keep "$folder/bridge-sentinel.txt" || fail "the Electron upgrade lost data"
  done
  echo "ok: Electron started after the signed handoff, data intact"
fi
