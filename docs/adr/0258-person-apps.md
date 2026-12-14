# 0258. Agents use the person's own apps, on every connected computer, through the accessibility tree

- Status: Accepted
- Date: 2026-11-26 (ported to TALOS from `agentes-chat/agentes-chat` ADR 0258)
- Amends: ADR 0031 §7 (the owner's real desktop), §1a's `owner_desktop` and §15 for apps on a person's computer
- Builds on: ADR 0054 (the screen layer), ADR 0062 (the agent's own desktop), ADR 0255 (OS permission waits)
- Code: `packages/adapters/src/machine-protocol.ts` (`PERSON_APPS_PROTOCOL` 77, `apps.run`, `APPS_COMMANDS`, `AGENT_DESKTOP_VERSION`, `AGENT_DESKTOP_SHA256`, `hello.apps`), `apps/server/runner/apps.ts` (`AppControl`), `handlers.ts`, `daemon.ts` (`appsStop`), `packages/engine/src/desktop/person-apps.ts` (`apps_list`, `apps_read`, `apps_act`, `agentPersonAppsStatus`), `packages/adapters/src/runner-control.ts` (`ControlStatus.apps`, `apps.stop`), `apps/desktop/src/windows/Popover.tsx` (`AppUseRow`), `apps/desktop/scripts/fetch-agent-desktop.ts`, `.github/workflows/desktop.yml`

## Context

ADR 0031 §7 kept the person's real desktop behind opt-ins and custom helpers. Meanwhile `agent-desktop` (Vercel Labs, Apache-2.0, v1.3.1) reads an application's accessibility tree (AX on macOS 13+, UI Automation on Windows 10 1809+, AT-SPI on Linux) as JSON with element refs (`@<snapshot>:eN`) and executes headless accessibility actions without moving the person's cursor or stealing focus.

## Decision

1. **Off by default (`PERSON_APPS_ENABLED=false`).** Agents do not receive `apps_list`, `apps_read`, or `apps_act` unless `PERSON_APPS_ENABLED=true` is enabled on the server (`enabled: true` in `createPersonAppsToolSource`). When enabled, connected computers whose runner works as the person's own user (never `system` mode, where agents are separate OS users) serve the person's apps on macOS, Windows, and Linux graphical sessions (`DISPLAY` or `WAYLAND_DISPLAY`), and agents with `desktop:use` and `run_code` enabled (`sandbox.enabled` via `getSandboxSettings`) receive `apps_list`, `apps_read`, and `apps_act` when their connected computer speaks `PERSON_APPS_PROTOCOL` (77).
2. **Bundled with Electron.** The Electron desktop app ships `agent-desktop` (and `agent-desktop-macos-helper` on macOS, universalized via `lipo`) in `apps/desktop/resources/binaries` -> `bin/` beside `agentes-runner`, fetched by `apps/desktop/scripts/fetch-agent-desktop.ts` with SHA-256 verification against `AGENT_DESKTOP_SHA256` and signed with the app so macOS credits Accessibility to TALOS. Runners installed outside the app download and SHA-256 verify the same pinned release into `<runner home>/bin/agent-desktop-<version>/`, unpacking Windows `.tar.gz` archives via `System32\tar.exe` with relative filenames.
3. **One command at a time, with runner-enforced flags.** `apps.run` permits only `APPS_COMMANDS` and `FLAGS` (no `--headed`, coordinates, pointer moves, `--force`, window ids, `--activate`, sessions, clipboard, or MCP server). Text for `type` and `set-value` passes strictly on `stdin`, and stdout/stderr are never logged.
4. **TALOS itself is never controllable.** The runner and tools block any app matching `/talos|agentes/i` (display name, bundle id `app.talos.desktop`, executable) as well as personal web browsers (where TALOS may be signed in as the user). `list-apps` and `list-windows` filter matching entries as defense in depth (`filterOwnEntries`), `snapshot` and `find` drop any snapshot whose app or window/match path mentions TALOS or `agentes.chat`, and `apps_act` accepts only refs previously issued to that same agent by an allowed snapshot. `AGENT_DESKTOP_*` variables are stripped from the child environment, and each agent keeps an isolated state root under `<runner home>/apps/<agent>`.
5. **Approvals match the agent's level.** `apps_act` is marked `sensitive` with `asksNobody`: typing without line breaks, filling, focusing, scrolling, opening, pressing non-sending keys, and acting on refs whose names contain no send/pay/publish/delete words (`costlyElement`) run without prompting at the default approval level; clicks on costly elements, pressing `Enter`/`Delete` or non-Shift shortcuts (`cmd+shift+d`, `ctrl+v`, etc.), newlines in `type`, uncached refs, `never`/`always` agent policies, and org-wide `requireApproval` are enforced identically to other tools (`apps_list` and `apps_read` are in `LOOKS_ONLY`).
6. **Visible and stoppable in the menu bar.** While an agent acts in an app, `Popover.tsx` shows an `AppUseRow` with a Stop button (`apps.stop`, refusing that agent's app commands for 10 minutes), and the tray icon shows the active ring (`browserBadgeOf`).
7. **OS permission waits.** `PERM_DENIED` from `agent-desktop` triggers ADR 0255's `accessibility` wait (unless `accessibilityAllowed()` already returns `true`) and returns `permissionWaitText(machineName, "accessibility")`.

## Consequences

- Agents on connected desktop computers can automate native apps across macOS, Windows, and Linux without disrupting the user's mouse/keyboard, while TALOS's own UI and approvals remain unreachable.
- Custom-drawn canvases without accessibility trees expose few or no refs; `apps_read` informs the agent when no controls are exposed.
