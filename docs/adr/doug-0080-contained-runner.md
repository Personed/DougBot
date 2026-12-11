# doug-0080: A runner in a box gives its agents the whole box

Status: accepted, 2026-12-01

## Context

On a computer whose runner runs as a user with administrator rights, every CLI runs in its own sandbox (ADR 0053 §3):
Antigravity's terminal has no network (`--sandbox`, `enableTerminalSandbox`, `AGY_SANDBOX_NOTE`, ADR 0143), Codex runs
in `workspace-write` with no network and asks before anything else. That keeps the computer safe and makes the agents
worse: a turn that needs `curl`, `git clone`, a package or a download goes around through `run_code` or gives up. Run
on the same tasks in a test install where the whole host is boxed and the CLIs run with full access, the same models
did the work directly and scored higher.

## Decision

The computer's owner can box the runner itself: no sudo (a user namespace with `no_new_privs`), none of the
computer's own files (only the runner's state, the agents' folders and the CLIs, read-only), no private network
(nothing in 10/8, 172.16/12, 192.168/16, 100.64/10, 169.254/16, fc00::/7, fe80::/10), the internet open, and the
server's port alone from the host. The box's launcher sets `TALOS_RUNNER_CONTAINED=1` (`apps/server/runner/contained.ts`).

With it, a `work` turn runs with the whole box:

- Antigravity: no `--sandbox`, settings `always-proceed`, no terminal sandbox, access outside the workspace; over ACP
  every permission it asks for is given (`agyAcpAllows`); no sandbox note in its context.
- Codex: `danger-full-access`, and on app-server `approvalPolicy: never`.

A `plan` turn and the team's right hand (`locked`, ADR 0137 §4) keep their sandboxes. Claude Code and OpenCode are
unchanged.

The flag only lifts the CLIs' sandboxes; the box is what keeps the computer safe. Nothing sets the flag but the
launcher that made the box.

## Consequences

- This server's runner runs in such a box (bwrap + pasta + nftables), its launcher outside the repository, next to
  the runner's state.
- Installs that don't box the runner behave as before.
- Making the box part of the installer, so every new install gets it, is a later step.
