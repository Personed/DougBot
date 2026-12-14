# doug-0164: A runner installed from the terminal updates itself

Status: accepted (2026-12-09). This instance's own; builds on ADR 0025 (the runner and its bundle), ADR doug-0005
(restart at a stopping point) and docs/adr/doug-0108-contained-runner-everywhere.md (the runner's box).

## Context

A computer connected with the install command (`curl …/install | sh`) kept the runner it was installed with. A fix in
the runner reached it only when someone ran the install command again or `talos-runner update`, and nobody knew they
had to. A bug fixed on the server the same day kept showing on those computers ("reconectar" on an OpenCode account
whose turns the fixed runner answers). The desktop app updates its own runner, and the server's own computer is
updated by the deploy, but the terminal's install had no way to keep up.

## Decision

1. **The server says which runner it hands out.** At boot it reads the SHA-256 of `/runner/agentes-runner.mjs` (the
   same bytes as `talos-runner.mjs`; `runnerBundleSha256` in `apps/server/src/runner-bundle.ts`) and sends it in
   every `welcome` as `runner.sha256` (`MachineHubDeps.runnerSha256`). A deploy restarts the server, every runner
   reconnects, so every runner hears of a new bundle within a minute of it. No protocol number: an older runner
   ignores the field.
2. **A runner that runs another restarts at a stopping point.** On `welcome`, a `start` runner compares the server's
   digest with its own file's and, when they differ, asks `restartWhenIdle` (ADR doug-0005: new turns wait, what runs
   finishes, at most 30 minutes) and exits with `RESTART_EXIT` for its service to start it again
   (`updateFromServer` in `daemon.ts`).
3. **The start takes the new bundle, outside any box.** A start under its service downloads the server's bundle
   before anything else, checks that it is a runner, and when it differs writes it over its own file (a `.new` file
   renamed over it) and exits with `RESTART_EXIT` again, so the new code starts (`updateAtStart` in `main.ts`,
   `updateScript` in `apps/server/runner/auto-update.ts`). A failed download is logged and the runner it has starts.
   The runner inside a box never writes: its file is read-only there, and nothing inside the box (where the agents
   work) writes what the next start, outside it, trusts. It only asks for the restart; its launcher updates.
4. **No loop.** The restart for a digest is noted in the runner's home (`auto-update.json`); the same digest is not
   asked for again within 6 hours, so a start that can't download it doesn't restart over and over
   (`restartForUpdate`).
5. **Who updates itself.** Only a runner installed with the terminal's command, under its service (systemd or
   launchd, `AGENTES_RUNNER_SERVICE`), which starts it again after the restart (`autoUpdateRefusal`). Not the desktop
   app's runners (the app updates them), not the server's own computer (`host`, the deploy updates it), not a root
   runner in system mode (it never takes code from the server, as `update` already refused), not a single compiled
   executable, not a runner started by hand in a terminal, and not Windows, whose runner runs without one of those
   services. `TALOS_RUNNER_AUTO_UPDATE=off` in the service's environment keeps a runner as it is.

## Consequences

- A fix to the runner reaches every terminal-installed computer at the next deploy, at a stopping point, without
  anyone touching it. Running the install command again still works and is no longer needed for that.
- The runner already ran code from the server it is paired with (it was installed from it, and `update` fetched from
  it); this only does it without asking. A root runner still never does.
- The service unit isn't rewritten by the automatic update (the install command and `update` do that). A change that
  needs a new unit still needs one of them, and says so.
