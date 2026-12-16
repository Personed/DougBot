#!/usr/bin/env bash
# Called with the already-installed app on the disposable Android QA emulator.
# Its session, chat and single ordinary switch come from the loopback fixture.
set -euo pipefail
out="${ANDROID_QA_DIR:?}/offline"
mkdir -p "$out"
adb="${ANDROID_HOME:?}/platform-tools/adb"
[[ ${ANDROID_SERIAL:-} == emulator-5554 ]]
package=app.talos.development
port=18530

HARNESS_ANDROID_OFFLINE=1 HARNESS_QUIET=1 bun --no-env-file apps/mobile/harness/server.ts "$port" > "$out/fixture.log" 2>&1 &
fixture=$!
trap 'kill "$fixture" 2>/dev/null || true; "$adb" reverse --remove "tcp:$port" >/dev/null 2>&1 || true' EXIT

status() {
  curl --fail --silent --max-time 3 "http://127.0.0.1:$port/_qa/android-offline"
}
for _ in {1..50}; do
  if status > "$out/initial.json"; then break; fi
  sleep 0.5
done
channel=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["channelId"])' < "$out/initial.json")
label=$(python3 -c 'import json,sys; print(json.load(sys.stdin)["label"])' < "$out/initial.json")
launch() {
  "$adb" shell am start -W -a android.intent.action.VIEW -d "talos:///chat/$channel" "$package" > "$out/launch-$1.txt"
  grep -q '^Status: ok' "$out/launch-$1.txt"
}
stop() {
  "$adb" shell am force-stop "$package"
  if "$adb" shell pidof "$package" >/dev/null 2>&1; then
    echo 'App process survived force-stop' >&2
    return 1
  fi
}
switch_xy() {
  local wanted=$1 tag=$2
  timeout 10s "$adb" shell uiautomator dump /sdcard/talos-android-offline.xml >/dev/null 2>&1 || return
  "$adb" exec-out cat /sdcard/talos-android-offline.xml > "$out/$tag.xml" || return
  python3 - "$out/$tag.xml" "$label" "$wanted" "$package" <<'PY'
import re
import sys
import xml.etree.ElementTree as ET
path, label, checked, package = sys.argv[1:]
for node in ET.parse(path).iter("node"):
    if (node.get("package") != package or node.get("enabled") != "true"
        or node.get("content-desc") != label or node.get("checked") != checked):
        continue
    bounds = tuple(map(int, re.findall(r"\d+", node.get("bounds", ""))))
    if len(bounds) == 4:
        left, top, right, bottom = bounds
        if right > left and bottom > top:
            print((left + right) // 2, (top + bottom) // 2)
            break
else:
    raise SystemExit(1)
PY
}
wait_switch() {
  local coords
  for _ in {1..20}; do
    if coords=$(switch_xy "$@"); then
      printf '%s\n' "$coords"
      return
    fi
    sleep 1
  done
  timeout 8s "$adb" exec-out screencap -p > "$out/$2-failure.png" || true
  echo "Switch '$label' did not reach checked=$1 ($2)" >&2
  return 1
}
assert_state() {
  local prepared=$1 count=$2 rev=$3 result=$4
  status > "$out/$result.json"
  python3 - "$out/$result.json" "$prepared" "$count" "$rev" <<'PY'
import json
import sys
path, expected, count, rev = sys.argv[1:]
state = json.load(open(path))
assert state["prepared"] is (expected == "true"), state
assert state["rev"] == int(rev), state
assert len(state["events"]) == int(count), state
if count == "1":
    event, = state["events"]
    assert event["prepared"] and event["requestId"], state
PY
}

"$adb" reverse "tcp:$port" "tcp:$port"
stop
launch online
coordinates=$(wait_switch false before)
"$adb" exec-out screencap -p > "$out/before.png"
"$adb" reverse --remove "tcp:$port"
read -r x y <<< "$coordinates"
"$adb" shell input tap "$x" "$y"
wait_switch true edited > /dev/null
assert_state false 0 1 before-relaunch

# Backgrounding is what gives the normal AppProviders snapshot its flush opportunity.
# Force-stop then destroys the process (and its in-memory query client) before a normal deep-link relaunch.
"$adb" shell input keyevent KEYCODE_HOME
sleep 3
stop
launch offline
wait_switch true reopened-offline > /dev/null
"$adb" exec-out screencap -p > "$out/reopened-offline.png"
assert_state false 0 1 before-reconnect

"$adb" reverse "tcp:$port" "tcp:$port"
acknowledged=false
for _ in {1..75}; do
  if assert_state true 1 2 ack 2>/dev/null; then
    acknowledged=true
    break
  fi
  sleep 1
done
"$acknowledged"
wait_switch true reconnected > /dev/null
"$adb" exec-out screencap -p > "$out/reconnected.png"
# Give the settled ACK the same normal background flush before verifying it does not replay.
sleep 2
"$adb" shell input keyevent KEYCODE_HOME
sleep 3
stop
opens_before=$(status | python3 -c 'import json,sys; print(json.load(sys.stdin)["socketOpens"])')
launch after-ack
wait_switch true reopened-after-ack > /dev/null
# Prove the relaunched app is connected before watching a full block-retry interval for duplicate writes.
socket_opened=false
for _ in {1..45}; do
  if status | python3 -c 'import json,sys; sys.exit(json.load(sys.stdin)["socketOpens"] <= int(sys.argv[1]))' "$opens_before"; then
    socket_opened=true
    break
  fi
  sleep 1
done
if ! "$socket_opened"; then
  echo "No new WebSocket from the app after relaunching with network restored." >&2
  exit 1
fi
sleep 12 # BLOCK_RETRY_MS in @talos/client is 10,000 ms.
assert_state true 1 2 final
echo 'Native app: edited offline, survived force-stop/relaunch, ACKed once on reconnect, no write after another relaunch.' > "$out/result.txt"
