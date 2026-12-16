#!/usr/bin/env bash
# Dedicated GitHub Actions emulator. The app talks only to a synthetic server on adb reverse.
set -euo pipefail

out=${ANDROID_QA_DIR:?set ANDROID_QA_DIR to an empty evidence directory}
package=app.talos.development
apk=apps/mobile/android/app/build/outputs/apk/release/app-release.apk
export ANDROID_SERIAL=emulator-5554
adb="${ANDROID_HOME:?}/platform-tools/adb"
port=18530

cleanup() {
  status=$?
  trap - EXIT
  timeout 8s "$adb" logcat -b crash -d > "$out/android-crash.log" 2>&1 || true
  timeout 8s "$adb" emu kill >/dev/null 2>&1 || true
  if [[ -n ${server_pid:-} ]]; then kill "$server_pid" 2>/dev/null || true; fi
  if [[ -n ${emulator_pid:-} ]]; then kill "$emulator_pid" 2>/dev/null || true; fi
  exit "$status"
}
trap cleanup EXIT

bun --no-env-file -e '
  Bun.serve({
    hostname: "127.0.0.1", port: 18530,
    fetch(request) {
      const path = new URL(request.url).pathname;
      console.log(request.method, path);
      if (path === "/health") return new Response("ready");
      if (path === "/api/auth/get-session") return Response.json(null);
      return new Response(null, { status: 404 });
    },
  });
' > "$out/smoke-server.log" 2>&1 & server_pid=$!
for _ in {1..30}; do
  if curl --fail --silent "http://127.0.0.1:$port/health" -o /dev/null; then break; fi
  sleep 1
done
curl --fail --silent "http://127.0.0.1:$port/health" -o /dev/null

emulator="$ANDROID_HOME/emulator/emulator"
test -s "${ANDROID_AVD_HOME:?}/talos-pr43.ini"
"$emulator" -list-avds | tee "$out/avds-at-start.txt" | grep -Fx talos-pr43
"$emulator" -avd talos-pr43 -port 5554 -accel on -no-window -no-audio -no-boot-anim \
  -no-snapshot -no-metrics -gpu swiftshader -memory 3072 > "$out/emulator.log" 2>&1 & emulator_pid=$!

wait_for_android() {
  local stage=$1 wait_seconds=$2 ready=$3
  local deadline=$((SECONDS + wait_seconds))
  while ! "$ready"; do
    if ! kill -0 "$emulator_pid" 2>/dev/null; then
      if wait "$emulator_pid"; then exit_code=0; else exit_code=$?; fi
      echo "Emulator exited ($exit_code) before $stage." >&2
      tail -60 "$out/emulator.log" >&2
      return 1
    fi
    if (( SECONDS >= deadline )); then
      echo "Timed out waiting for $stage." >&2
      timeout 5s "$adb" devices -l >&2 || true
      tail -60 "$out/emulator.log" >&2
      return 124
    fi
    sleep 2
  done
  echo "Ready: $stage"
}
adb_attached() { [[ $(timeout 5s "$adb" get-state 2>/dev/null) == device ]]; }
android_booted() { [[ $(timeout 5s "$adb" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r') == 1 ]]; }
wait_for_android 'ADB device' 150 adb_attached
wait_for_android 'Android system boot' 240 android_booted
"$adb" shell getprop ro.build.version.sdk | tr -d '\r' | tee "$out/android-api.txt" | grep -qx 36
"$adb" shell getprop ro.product.cpu.abi | tr -d '\r' | tee "$out/android-abi.txt" | grep -qx x86_64
"$adb" shell input keyevent KEYCODE_WAKEUP
"$adb" shell wm dismiss-keyguard
"$adb" reverse "tcp:$port" "tcp:$port"
"$adb" install "$apk" | tee "$out/install.txt"
"$adb" shell pm path "$package" > "$out/installed-package.txt"
"$adb" shell am start -W -a android.intent.action.VIEW -d 'talos:///sign-in?via=email' "$package" | tee "$out/launch.txt"
grep -q '^Status: ok' "$out/launch.txt"

# Verify the real app reached its email form, not just an activity, splash or server chooser.
# A cold start can show the chooser first even with the email deep link. Select only our pinned loopback host.
sign_in_state() {
  python3 - "$out/sign-in.xml" "$package" "127.0.0.1:$port" <<'PYUI'
import re
import sys
import xml.etree.ElementTree as ET

path, package, host = sys.argv[1:]
nodes = [n for n in ET.parse(path).iter("node") if n.get("package") == package]

def labels(n):
    # AuthScaffold inserts U+2060 after a word's hyphen to keep it visually unbroken.
    return {n.get(k, "").strip().replace("\u2060", "").replace("’", "'").casefold()
            for k in ("text", "content-desc")}

email_titles = {"what's your e-mail?", "qual é o seu e-mail?"}
local_tags = {f"signing in on {host}", f"entrando em {host}"}
has_title = any(labels(n) & email_titles for n in nodes)
has_local_tag = any(labels(n) & local_tags for n in nodes)
has_input = any(n.get("class") == "android.widget.EditText" and n.get("enabled") == "true"
                and labels(n) & {"email", "e-mail"} for n in nodes)
if has_title and has_local_tag and has_input:
    print("email")
    raise SystemExit(0)

loopback = {f"Continue on {host}", f"Continuar em {host}"}
buttons = [
    n for n in nodes
    if n.get("class") == "android.widget.Button"
    and n.get("content-desc") in loopback
    and n.get("clickable") == n.get("enabled") == "true"
]
if len(buttons) == 1:
    m = re.fullmatch(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", buttons[0].get("bounds", ""))
    if m:
        left, top, right, bottom = map(int, m.groups())
        if left < right and top < bottom:
            print("loopback", (left + right) // 2, (top + bottom) // 2)
PYUI
}

rendered=false
tapped_loopback=false
for _ in {1..15}; do
  if timeout 12s "$adb" shell uiautomator dump /sdcard/talos-sign-in.xml >/dev/null 2>&1; then
    "$adb" pull /sdcard/talos-sign-in.xml "$out/sign-in.xml" >/dev/null
    state=$(sign_in_state)
    if [[ $state == email ]]; then
      rendered=true
      break
    fi
    if [[ $state == loopback\ * ]] && ! "$tapped_loopback"; then
      cp "$out/sign-in.xml" "$out/sign-in-server-choice.xml"
      "$adb" exec-out screencap -p > "$out/sign-in-server-choice.png"
      read -r _ x y <<< "$state"
      "$adb" shell input tap "$x" "$y"
      tapped_loopback=true
    fi
  fi
  sleep 2
done
"$adb" exec-out screencap -p > "$out/sign-in.png"
if ! "$rendered"; then
  echo "Did not reach the native email form on the synthetic loopback server." >&2
  exit 1
fi
grep -q '^GET /api/auth/get-session$' "$out/smoke-server.log"
"$adb" shell pidof "$package" > "$out/android-pid.txt"
echo 'Installed x86_64 APK rendered normal sign-in from its embedded JS and reached the synthetic loopback server.'   | tee "$out/smoke-result.txt"

# Continue on the same virtual device with the same installed APK. Its only service is now
# the offline fixture; no smoke session, port listener or process leaks into the next case.
kill "$server_pid"
wait "$server_pid" 2>/dev/null || true
unset server_pid
bash apps/mobile/scripts/android-emulator-offline.sh
