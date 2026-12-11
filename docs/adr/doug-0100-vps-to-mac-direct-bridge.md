# doug-0100: Direct VPS to Mac Bridge (Native Automation & Computer Use)

Status: accepted, 2026-11-29. This instance's own.

## Context

In a hybrid TALOS topology — a VPS hosting the server and workspace agents alongside a user's personal Mac running the TALOS Desktop app — the VPS could already tunnel commands and file operations to a connected Mac through the runner's outbound WebSocket (`connected` machine). However, seven concrete architectural gaps prevented seamless, secure direct use of a user's Mac from VPS-hosted agents:

1. **Right Hand (`@doug`) was locked out of personal connected Macs**: `seatOn` in `packages/engine/src/right-hand-seats.ts` refused any machine other than the workspace's own Linux host (`not_home`). As a result, a user's personal assistant running on the VPS could not act on their own connected Mac even when `mayUseDevice` explicitly allowed it.
2. **Incomplete `computer` parameter parity**: `run_code`, `read_file`, `write_file`, and `list_files` supported `computer`, but `request_folder_access`, `export_file`, `run_skill_script`, and the `browser_*` tools remained bound exclusively to the agent's own host machine.
3. **No background persistence or AC-only energy controls on macOS**: Closing the TALOS Desktop app stopped the paired runner child processes, cutting the VPS off from the Mac; meanwhile, there was no opt-in way to prevent idle sleep while plugged into AC power.
4. **Incomplete macOS TCC permission visibility and entitlements**: The Desktop app surfaced Screen Recording and Full Disk Access, but neither requested nor guided users through Accessibility (`AXIsProcessTrusted` / `Privacy_Accessibility`) or Automation / AppleEvents (`NSAppleEventsUsageDescription`, `com.apple.security.automation.apple-events`, `Privacy_Automation`), which native macOS automation and Computer Use require.
5. **No first-class native macOS automation layer**: Automating macOS apps, Shortcuts, AppleScript, or the clipboard required raw shell commands (`run_code`), bypassing typed per-app approvals, argument validation, and `untrustedBlock` wrapping.
6. **No native macOS Computer Use surface**: `desktop_do`, `desktop_read`, and `desktop_screenshot` only worked on Linux Xvnc/XFCE isolated agent desktops (`ADR 0062`), leaving `ADR 0031 §7` (native macOS `ScreenSurface` over Accessibility + CoreGraphics + `screencapture` without Xvnc/XFCE) unimplemented.
7. **Safety guardrails for personal Mac screens**: Driving a person's live Mac screen demands stricter controls than an isolated Linux sandbox — strict owner-only access (never teammates, admins, or routines), explicit per-session approval, an always-visible Notch indicator with one-click Stop, and immediate pause upon physical mouse/keyboard input.

## Decision

### 1. Unlock Right Hand (`@doug`) on Connected Macs (Personal Seat Only)

- `seatOn` and `machineScope` in `packages/engine/src/right-hand-seats.ts` allow `machine.kind === "connected"` **strictly** when a real interactive workspace member (`userId !== SHARED_SEAT`) is behind the call and `mayUseDevice` approves that requester for the target machine.
- `SHARED_SEAT` is never permitted on a connected personal machine — both `seatOn` and `machine-hub.ts` (`outgoing`) hard-block `SHARED_SEAT` on `connected` machines. Routines, unauthorized teammates, and background triggers without an authorized requester are refused.
- `machine-hub.ts` sets a 90 s timeout for `mac.*` requests.

### 2. Full `computer` Parameter Parity

- **`request_folder_access`** (`packages/engine/src/sandbox-tools.ts`, `packages/engine/src/machine-access.ts`): accepts optional `computer`, validates device access via `pickDevice` + `checkDeviceUse`, refuses managed workspace hosts, and resolves the Right Hand requester's personal seat via `machineScope`.
- **`export_file` and `run_skill_script`** (`packages/engine/src/sandbox-tools.ts`): accept optional `computer`, accept absolute paths on connected devices when `computer` is specified, and route execution through `run(...)` on the selected machine.
- **`browser_*` tools** (`packages/engine/src/browser/status.ts`, `packages/engine/src/browser/tools.ts`): extract `machineBrowserStatus(hub, orgId, machineId)` and add optional `computer` to all `browser_*` tools (except `browser_profile`), enforcing `checkDeviceUse`, isolating look-memory keys per `remoteMachineId`, omitting the VPS `desktop` flag on remote computers, and exposing browser tools whenever a connected device in the workspace serves a browser.

### 3. macOS Background Persistence (`LaunchAgent`) & AC-Only Energy Controls

- **Background service**: `apps/server/runner/service.ts` defines `DESKTOP_LAUNCHD_PREFIX`, `desktopLaunchAgentLabel`, and `desktopLaunchAgentPlist`. On macOS, `apps/desktop/src-tauri/src/runners.rs` and `lib.rs` expose `background_service_get` / `background_service_set`; when enabled, quitting the Desktop app hands paired homes off to user `LaunchAgent`s (`~/Library/LaunchAgents/`), and relaunching the app unloads those agents before re-attaching child runners cleanly.
- **AC-only `caffeinate -i`**: `apps/server/runner/power.ts` implements `AcCaffeinate`, which checks `pmset -g batt` on `darwin` and spawns `caffeinate -i -w <pid>` only while `keepAwakeOnAc` is enabled and the Mac is on AC power, terminating it immediately on battery or shutdown. Controlled from `apps/desktop/src/windows/prefs/General.tsx` and persisted via `RunnerConfig.keepAwakeOnAc`.

### 4. macOS TCC Permissions & Entitlements

- `apps/desktop/src-tauri/Info.plist` adds `NSAppleEventsUsageDescription` (localized across all 13 `locales/*.lproj/InfoPlist.strings` bundles) and `apps/desktop/src-tauri/Entitlements.plist` adds `com.apple.security.automation.apple-events`.
- `apps/desktop/src-tauri/src/prepare.rs` exposes `accessibility_access` via `AXIsProcessTrusted` FFI and opens `Privacy_Accessibility` and `Privacy_Automation` in System Settings.
- `apps/desktop/src/control/this-mac.ts`, `permissions.ts`, and `ui/permissions.tsx` display Accessibility and Automation status cards alongside Screen Recording and Full Disk Access, localized across all 14 desktop locales.

### 5. Native macOS Automation Layer (`protocol 76`, `mac.*` & `mac_*` Tools)

- **Protocol (`packages/adapters/src/machine-protocol.ts`)**: bumps `MACHINE_PROTOCOL_VERSION` to `76` (`MAC_AUTOMATION_PROTOCOL = 76`, `MAC_DESKTOP_PROTOCOL = 76`), adds `RunnerTools.macAutomation`, `"user_interrupted"` to `MachineErrorCode`, and five typed ops: `mac.open_app`, `mac.run_shortcut`, `mac.applescript`, `mac.clipboard_read`, `mac.clipboard_write`.
- **Runner (`apps/server/runner/mac-automation.ts`, `handlers.ts`, `daemon.ts`)**: darwin-only `MacAutomationRunner` executing `/usr/bin/open`, `/usr/bin/shortcuts`, `/usr/bin/osascript` (script via stdin, never shell interpolation), `/usr/bin/pbpaste`, and `/usr/bin/pbcopy` via direct `execFile`/`spawn`, with strict input bounds, leading-`-`/NUL rejection, `redactCommon` output redaction, and explicit TCC `-1743` error mapping. Gated by `access.tools.macAutomation` (with fallback to `desktop` when unset) and exposed in `apps/desktop/src/windows/prefs/Tools.tsx`.
- **Engine (`packages/engine/src/mac-tools.ts`, `tools/gateway.ts`, `tools/run-policy.ts`)**: registers `createMacToolSource` offering:
  - `mac_open_app`: launches/focuses a native macOS app (logged in `audit_log`).
  - `mac_run_shortcut`: executes a macOS Shortcut; output wrapped in `untrustedBlock` (logged in `audit_log`).
  - `mac_applescript`: mandatory Tool Gateway approval (`sensitive: true`) with `rememberTarget` scoped per target app (`tools/gateway.ts` supports `rememberTarget` on built-in tools); output wrapped in `untrustedBlock` and audited.
  - `mac_clipboard`: `read` runs without approval and wraps output in `untrustedBlock`; `write` requires Tool Gateway approval (`sensitive: true` with `asksNobody` on `read`) and is audited.
  - All four tools are listed in `ELSEWHERE` (`tools/run-policy.ts`), blocking autonomous routines and widgets.

### 6. Native macOS Computer Use Foundation (`ADR 0031 §7`, No Xvnc/XFCE)

- **Native Helper (`apps/server/runner/mac-desktop-helper.swift`, `apps/server/runner/mac-desktop.ts`)**: long-lived Swift JSON-lines helper using macOS `ApplicationServices` (`AXUIElement`), `CoreGraphics` (`CGEvent`, `CGEventSource.secondsSinceLastEventType`), and `/usr/sbin/screencapture`. `formatMacLook` emits `[ref=eN]` accessibility snapshots directly compatible with `packages/engine/src/screen/observation.ts`.
- **Runner Guardrails**:
  - Single-controller session lock (`desktop_busy` for competing agents).
  - Physical input detection comparing HID idle time against elapsed time since the runner's last synthetic event; immediately pauses the session and returns `user_interrupted`.
  - Refuses session-ending UI targets (`Shut Down`, `Log Out`, `Restart`, `Lock Screen`, `Sleep`, Portuguese equivalents) and shortcuts (`ctrl+cmd+q`, etc.).
  - Exposes `macDesktop` state in `ControlStatus` and `desktop.stop` in `runner-control.ts` / `control.ts`.
- **Notch Indicator & Instant Stop (`apps/desktop/src/control/notch.ts`, `apps/desktop/src/windows/Notch.tsx`)**: surfaces an active `macDesktop` session in the MacBook notch with an immediate red **Stop / Parar** button invoking `{ type: "desktop.stop" }`.
- **Engine Guardrails (`packages/engine/src/desktop/status.ts`, `packages/engine/src/desktop/tools.ts`)**:
  - `machineDesktopUseStatus` validates connected Macs at `MAC_DESKTOP_PROTOCOL` without requiring Linux `commands` or Xvnc/XFCE.
  - `desktop_do`, `desktop_read`, and `desktop_screenshot` accept optional `computer`.
  - **Strict owner-only enforcement**: `checkCall`, `linkFor`, and `ownedMacs` verify `personBehindCall(ctx) === comp.pairedByUserId`; non-owners, org admins, teammates, and routines are always refused.
  - **Explicit owner-only approval**: `desktop_do` targeting a connected Mac sets `sensitive: true` with `approvers` pinned to `[ownerUserId]` (`required: true, personal: true, requesterDecides: true`) and never creates standing "always approve" rules for Mac screen control.

## Security & Privacy Summary

- No database schema migrations were added; existing tables (`machines`, `right_hand_seats`, `device_access_requests`, `machine_access_requests`, `audit_log`, `approvals`, `approval_rules`) enforce all authorization and auditing.
- Every external output from macOS (screen snapshots, AppleScript output, Shortcut output, clipboard contents) is framed in `untrustedBlock` before reaching the model.
- Zero shell interpolation is used in any `mac.*` or `desktop.*` macOS operation.

## Not Yet

- Live video streaming (`stream.open`) of a personal Mac screen back to the web UI (intentionally excluded for privacy; Notch indicator + physical interruption + Stop button cover local supervision).
- Fine-grained per-Shortcut allowlists beyond macOS's own Shortcuts TCC gate and TALOS's device access rules.
