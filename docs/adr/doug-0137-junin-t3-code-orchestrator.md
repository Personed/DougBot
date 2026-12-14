# ADR doug-0137: Coding Agents as Engineering Orchestrators over Headless T3 Code

- Status: Accepted
- Date: 2026-12-05

## Context

TALOS's coding agents (`@junin` and role-based programmers matching `isCoderRole`) previously ran software tasks directly through single-shot commands or individual CLI turns. Meanwhile, open-source T3 Code (`pingdotgg/t3code`) provides structured multi-session orchestration over MCP: isolated git worktrees, project registration/cloning, parallel multi-model sub-threads (`delegate_task` inside T3 Code), pending user-question handling, and PR/CI inspection.

Two constraints shaped the design:
1. **Zero desktop or mobile binary rebuilds**: Desktop (`apps/desktop/`) and mobile (`apps/mobile/`) apps must not be modified or rebuilt. Everything ships through `apps/server`, `@talos/adapters`, `@talos/engine`, and the runner bundle (`talos-runner.mjs`).
2. **Automatic reuse of TALOS AI accounts**: Users already authenticate Claude Code (subscriptions, setup-tokens, Coding Plans), Codex, Antigravity/Gemini, OpenCode, and Cursor inside TALOS (`machine_accounts`), with strict workspace/owner privacy (`ADR 0059 §3`). Users must never re-authenticate inside T3 Code.

## Decision

1. **Runner protocol 78 (`T3_CODE_PROTOCOL = 78`)**:
   - Add `t3.status`, `t3.call`, and `t3.stop` ops to `packages/adapters/src/machine-protocol.ts`, alongside `T3_CODE_ALLOWED_TOOLS` (23 curated orchestration, thread, project, worktree, PR read/create, and CI log/rerun tools — excluding destructive or host-wide admin tools such as `t3_project_delete`, `t3_environment_preferences_update`, `t3_theme_set`, `request_secret`, and `pull_request_merge`).
   - Bump `MACHINE_PROTOCOL_VERSION` to `78`. Older runners (`protocol < 78`) omit `t3_*` tools in `createT3CodeToolSource`, so coding agents fall back gracefully to `run_code`, `start_task`, and browser tools.

2. **Runner-managed headless T3 Code (`apps/server/runner/t3-code.ts`)**:
   - Locate `t3` on `PATH` / `T3_CODE_BIN` / local bins or install non-root on demand into the runner's tools cache (`npm install --prefix <toolsDir> t3@latest` or `bun add`).
   - Mirror authorized TALOS accounts into `<agentWorkspace>/.t3-code/userdata/settings.json` (`0600`) under `talos-*` `providerInstances` entries (`claudeAgent`, `codex`, `antigravity`, `opencode`, `cursor`), skipping `grok` (no T3 Code driver) and system-mode shared host Claude logins (`hosted`). Strip ambient host keys (`withoutSignIns`) from spawned `t3 serve` environments so mirrored instances stay authoritative.
   - Start one isolated loopback `t3 serve --base-dir <dir> --host 127.0.0.1 --port <ephemeral>` per active agent, authenticate via pairing code + PKCE `S256` OAuth (`/oauth/mcp/register`, `/oauth/mcp/decision`, `/oauth/mcp/token`), and speak Streamable HTTP JSON/SSE MCP with single-retry `401`/`404` recovery.
   - Hold the per-agent mutex only around server lifecycle/auth (not across long `tools/call` waits) so mid-run `steer` and `read` calls never deadlock behind `t3_thread_wait`.
   - Enforce `t3Grants` stripping + resolution inside `Supervisor.run` for system-mode multi-UID isolation.

3. **Engine integration & orchestrator playbook (`packages/engine/src/t3-code/`)**:
   - Eligibility (`eligible.ts`): `@junin`, `houseTemplate === "junin"`, or `isCoderRole(agent.role)`.
   - Privacy (`accounts.ts`): mirror only `status = "active"` rows in `machine_accounts` visible to the requester (`serves !== "owner"` or matching `createdBy`), ordered by `useOrder` ASC NULLS LAST.
   - Tool source (`tools.ts`): expose `t3_status`, `t3_capabilities`, `t3_ensure_project`, `t3_launch_thread`, `t3_send_thread`, `t3_wait_thread`, `t3_read_thread`, `t3_interrupt_thread`, and `t3_call` under `SANDBOX_SCOPE`, framing untrusted thread/PR/CI content with `untrustedBlock` and logging metadata-only `audit_log` rows.
   - Playbook (`playbook.ts`, injected in `context.ts` and prioritized in `cli-session/lean.ts`): hybrid clarify-then-spec refinement (including cleanup of casual/voice prompts), observability-first debugging (MCP/CLI logs, Datadog/Sentry/GitHub/CI before coding), 3-tier model routing (fast/cheap workhorse -> balanced -> frontier audit), parallel worktrees with live `say_now` checkpoints and mid-loop `steer`, real build/test + independent fresh QA thread + live TALOS browser QA on UI/web flows.

## Consequences

- Coding agents deliver higher reliability across multi-file features, bug fixes, and refactors while reusing existing TALOS accounts and runner security boundaries.
- Desktop and mobile apps remain untouched; older runners degrade smoothly without errors.
