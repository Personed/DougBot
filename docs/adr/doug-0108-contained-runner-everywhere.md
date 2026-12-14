# doug-0108: Every runner runs in a box where its computer can have one

Status: accepted (2026-12-02) · This instance's own · Builds on doug-0080 (a runner in a box gives its agents the whole
box), ADR 0053 §3 (a CLI's own sandbox), ADR 0059 (the computer's own sign-in), doug-0005 (restart at a stopping point)
and ADR 0153 (the setup's requirements step)

## Context

doug-0080 showed that agents work noticeably better when the runner itself is boxed and its CLIs run with full access
inside the box: Antigravity's terminal has no network under its own sandbox, Codex's `workspace-write` neither, so a turn
that needs `curl`, `git clone`, a package or a download goes around or gives up. The box that proved it was made by
hand on this server's computer: a launcher script and a systemd drop-in next to the runner's state, with its user id,
home, ports and tool folders written into them. Every other runner (people's own Linux computers, self-hosted servers,
Macs) still runs its CLIs inside their sandboxes.

A box that only one machine has is no product. It has to be made on any Linux computer from what that computer has,
reach computers that are already installed when they update, and never leave a runner that can't start.

## Decision

### 1. The runner is its own launcher

`talos-runner start` and `talos-runner host` run in a box when the computer can have one (`enterBox` in
`apps/server/runner/box.ts`): they gather what this computer has, check that a box works here, and then run the
runner again inside it (`supervise`), staying outside as the launcher that holds the home's lock, passes the service's
signals in and ends with the runner's own exit code. Where no box can be had they say why in one log line and go on
exactly as before, in the same process.

There is no generated launcher file and no service drop-in, on purpose:

- The service's unit is unchanged (`ExecStart=… start`), so a computer converts when its runner bundle updates, whichever
  way that happens (`talos-runner update`, the installer run again, `install.sh --when-idle`), with nothing to write
  into systemd that can go stale beside the bundle.
- Paths, user id, home, tool folders, the server's address and the ports come from the running install at every start.
  Nothing of this computer is written into the repository or into a file that outlives a change of the computer.
- The check, the fallback and the box are one code path for a service, a foreground `start` and the server's own
  computer (`host`), whose organizations' runners all run inside the one box.

### 2. What the box is

The same as the hand-made one (`box-plan.ts` is its plan, as plain functions of facts about the computer, tested with
no root and no network):

- **No sudo.** A user namespace with `no_new_privs` (bubblewrap): setuid programs don't elevate.
- **None of the computer's own files.** The root is bubblewrap's own: `/usr`, `/etc`, `/sys` and the system's links
  read-only; `/proc`, `/dev` and a `/dev/shm` of its own; `/tmp`, `/var/tmp` and `/run/user/<uid>` folders of the box's
  on the disk (`<runner home>/box`), so no D-Bus, ssh-agent or gpg-agent socket of the computer is reachable. The home
  is a private folder (`<runner home>/box/home`) that persists between starts, where what an agent installs for
  itself (`pip install --user`, caches, `~/.local/bin`) stays. Shown in it, at the same paths as outside (the runner's
  state stores absolute paths): the runner's own folder (its launchers and its pinned runtime read-only), the agents'
  work folders, the folders the owner allows (§6), the computer's tools (§3) and the CLIs' own sign-ins (§4). The
  environment is cleared: no token, key, proxy or agent socket of the computer reaches the box.
- **No private network.** The box lives in the network namespace pasta makes, with the computer's own internet,
  and an nftables table loaded in that namespace before anything runs (nothing inside can change it) rejects, at once,
  10/8, 172.16/12, 192.168/16, 100.64/10 (a VPN's, Tailscale's), 169.254/16 (the cloud's metadata), fc00::/7, fe80::/10
  and 64:ff9b::/96. DNS is the computer's own resolver, answered by pasta at one address (`--dns-forward`).
- **The server.** Reached according to where it is, from the address the box was made for (`serverAccess`):
  public (nothing to do), on this computer's loopback (its port alone is forwarded from the box's loopback by pasta, any
  other loopback port is closed), on the person's network or a VPN (that address and port alone are let through the
  firewall, and the name is pinned in the box's `/etc/hosts`), or on one of this computer's own addresses (not
  boxed: inside the box that address is the box's own, so the runner would never connect, and it says to use 127.0.0.1).
- **`TALOS_RUNNER_CONTAINED=1`** is set by the launcher on the runner inside, and only when the box is up
  (`contained.ts`, doug-0080). It is what lifts the CLIs' own sandboxes for `work` turns (Antigravity without
  `--sandbox`, Codex with `danger-full-access`); `plan` turns and the right hand keep theirs. A runner that finds it set
  is already boxed (this server's hand-made box) and does nothing.

### 3. Tools are derived from the computer, and a CLI installed later

Nothing about where the CLIs live is written down. At every start the runner reads the PATH of its own process and the
usual folders (`~/.local/bin`, `~/.bun/bin`, `~/.cargo/bin`, …) and, for each executable it finds in the home or under
`/opt` (the system's are in the box already), shows the narrowest thing that makes it run, read-only: the folder it was
installed to under `~/.local/share|lib|opt/<name>` or `/opt/<name>`; a toolchain's own folder when it is one the usual
managers use (`TOOL_HOMES`: `~/.bun`, `~/.cargo` with `~/.rustup`, `~/.nvm`, …); otherwise the file alone. Any other
hidden folder is never shown whole (it holds a tool's login as likely as its binary), and a folder with a `.env` at its
top never is. The box's `PATH` is its own `~/.local/bin`, then a folder of links to those files, then the system's.

A CLI installed later is shown at the next start of the runner; one an agent installs inside the box lives in the box's
home. For anything else, `talos-runner box allow <folder>` (§6) shows a folder, read-write or `--read-only`.

### 4. The computer's own sign-in

ADR 0059: a runner whose agents think with the computer's own Claude Code or Codex needs that login in the box. It is
shown only where it exists (`~/.claude/.credentials.json`, `~/.codex/auth.json`), read-write so a refreshed token lands
where the person's own sessions read it, with what in those folders runs code the next time the person uses the CLI
outside (settings, hooks, plugins, commands, agents, skills, prompts, `config.toml`) read-only over it. Claude Code
also refuses a login without its `~/.claude.json`, which holds the person's projects and any key of their MCP servers:
the box gets a file of its own with the account's names (`oauthAccount`, `userID`) and nothing else
(`seedClaudeConfig`). Every other CLI signs in through the runner's accounts, which live in the runner's own folder.
A computer whose agents think with accounts has none of this shown.

### 5. Check first, fall back always

A box is used only when it has been seen to work on this start, by running the real chain once (`checkBox`):

1. `bubblewrap`, `pasta` and `nft` are there (`setpriv` is used when present, so pasta dies with the launcher), and the
   computer lets a user make a namespace and mount in it. What bubblewrap and pasta say when it doesn't is turned into
   what to change (`explainFailure`): the sysctl, AppArmor, a bubblewrap or passt that is too old.
2. A script runs in the box on the runner's own runtime: the box is what it says, its home and `/tmp` take writes, every
   internet host this computer reaches (the coding CLIs' services, GitHub, the package registries) is reached from the
   box, every coding CLI and the agents' browser that runs on the computer runs in the box, and the server's
   `/api/health` answers. The comparison is with the computer itself, so a network that lets programs out only
   through a proxy (nothing reached, a proxy in the environment), a snap Chromium (it can't run with `no_new_privs`) or a
   CLI installed where the box shows nothing each keep the old mode, with the host or program named.
3. A server that doesn't answer from the box counts against the box only if it answers from outside.

If any of it fails the runner starts as it always did and the log says why and what to do. The check repeats at every
start, so a fixed computer boxes on its next one. A box that comes up and then ends within a minute of starting, three
times in a row (a runner that ends on its own for other reasons, such as a refused token, is not counted), is put aside
for an hour and a new version of the runner tries again at once (`afterRun`, `breakerOpen`). A restart asked while the box
is being checked (the update's `SIGUSR2`) waits for the runner instead of ending the launcher.

### 6. Existing installs, the installer, and what the owner can say

- **Updating converts.** An install whose runner updates boxes itself at its next start. The server's own computer
  that has a hand-made box (doug-0080) stays as it is. A first start shows the folders the agents were already
  allowed (`folders allow`, the app) and pins the server and workspace the box was made for, in a folder that is
  read-only inside the box (`box/`). The runner's config is the agents' to write, so a later change of it never widens
  the box, and what it says of the runner's mode (`system`, a home an app keeps) stops counting once the box has
  started, so a line planted in it can't take the box away at the next start. From then on a folder is shown with
  `talos-runner box allow <path> [--read-only]` (`folders allow` does it too) and `box forget`; the app, asking to
  allow a folder a box doesn't show, is told how.
- **The installer** (`install.sh --requirements box`, as root on Linux) installs `bubblewrap`, `passt` and `nftables`
  with apt, where the installer already installs packages. The self-host setup's requirements step offers it in simple
  mode (a Linux user's runner), and without apt names the packages. Where apt lacks one (Ubuntu 22.04 has no passt) it
  warns and the runner keeps the CLIs' own sandboxes. `service install` and `talos-runner update` say, in one line,
  whether the runner will be boxed and, if not, what is missing.
- **Opt-out.** `TALOS_RUNNER_BOX=off` for one run (a unit's `Environment=`, a shell), `talos-runner box off` for
  good (a marker in the runner's folder, read by the next start), `box on` to undo it.
- **Looking inside.** `talos-runner box status` runs the check and says whether the box is on and, if not, why;
  `box exec <command…>` runs a command in the box as the agents have it; `status` shows `in a box` beside the pid.

### 7. What stays as it was, and why

- **System mode and root** (`install.sh --system`): each agent is an OS user of its own, in its own systemd slice, with
  the loopback guard and its own network rules, which is a different wall. One user namespace around the root runner
  would take that wall down, and a box per agent (the same box inside each agent's worker) is its own change. System
  mode keeps the CLIs' sandboxes. A home the desktop app manages (`managedBy`) and a runner compiled to one executable
  keep theirs too.
- **macOS.** A user namespace, a network namespace and a firewall of one's own exist only on Linux. The Mac's
  `sandbox-exec` is deprecated and its profiles can't refuse a CIDR range (the private networks) nor give a process a
  private home with the same paths, so a box made from it would claim more than it keeps. The next step is a small Linux
  virtual machine per runner (Apple's `container` or Lima) running this same box inside, with the agents' folders shared
  in; until then a Mac's CLIs keep their sandboxes.
- **Windows.** AppContainer and Job Objects cover files and processes but not a firewall that refuses private ranges per
  process tree, nor a private home at the same paths. The next step is the Linux runner in a WSL2 distribution with this
  box inside; until then Windows keeps the CLIs' sandboxes.

## Consequences

- A boxed runner's background tasks end with the runner (outside a box they outlive it), so a restart at a stopping
  point waits for them too, up to the same limit (`restartWhenIdle`).
- Only what the computer shows to the box is there: a tool the person installed with `pip install --user` or in a folder
  of their own works in the box only if its folder is shown (`box allow --read-only`), or the agent installs its own
  (the box has the internet and a writable home).
- Rejecting the private ranges also closes the person's router, printers and NAS to the agents, which is the point.
- The sign-in folders of the computer's own Claude Code and Codex are shared read-write with an agent. Their
  settings, hooks and plugins that exist are read-only, but a file a CLI doesn't have yet could be created by an agent
  in the shared folder. Accounts connected through the runner (the product's own way) are in the runner's folder.
- A snap Chromium, a proxy-only network, an Ubuntu where AppArmor refuses user namespaces to bubblewrap and a computer
  without passt keep the old mode; each says so in the log at every start, and `box status` says what to change.
- The hand-made box on this server is untouched. Replacing it with the box the runner makes is a later step.

## Tried

On Ubuntu 24.04 (bubblewrap 0.9.0, passt, nftables 1.0.9): the check passes in about a second; inside the box the
user has no sudo and `NoNewPrivs` is set, DNS and the internet work, the forwarded server port answers and any other
loopback port, 10/8, 172.17.0.1, 192.168/16, the Tailscale address, 169.254.169.254 and the computer's own public
address are refused at once; the home shows only what §2 says; `claude auth status` is signed in through the shared
login, and every CLI runs; the real runner (the built bundle) starts in the box against a stand-in server and says `in a
box` in `status`; `SIGUSR2` ends it with 75 once idle, `SIGTERM` with 0, and a killed launcher takes the box with it. A
fake browser, a host the box can't reach and a server that is down each give the verdict §5 describes.

## Addendum, 2026-12-02: what agents leave can't open the box

The final review found ways for an agent inside the box to reach outside it through what the start reads or writes in
folders the agent can write. The start now:

- Moves the box's old temporary folder aside and makes a new one (`emptyDir`). A folder an agent locked can no longer
  make the start fail, which would have started the runner without its box.
- Reads the box's own `~/.claude.json` only if it is a plain file, never through a link or a pipe (`readJsonFile`). It
  writes that file by renaming a new file over it (`writeOwnFile`), so a planted link is replaced, never written
  through.
- Counts a box's end as a failure to start only within its first 10 s (`STEADY_MS`). After that, an agent killing the
  runner can't put the box aside.
- Creates, empty, every file and folder of a shared sign-in that runs code (`sealSignIns`), so they are always shown
  read-only. Before, an agent could create a hook the person's own CLI would run outside the box.
- Pins the box's workspace even when it has none (`workspace: null`). A workspace written later where agents write
  doesn't widen the box.

## Addendum, 2026-12-03: no box under SELinux enforcing

Tried on AlmaLinux 9.8 (passt 2026-07-28, bubblewrap 0.6.3), SELinux enforcing as installed: with `bubblewrap`,
`passt` and `nftables` there, the box passes its check and the runner starts in it, says `serving 0 organizations` and
`stopped`, and exits 0, so the computer never answers. With `setenforce 0` it stays up. Likely cause, not confirmed
(no denial was logged): pasta, confined by its policy, is refused the channel the launcher speaks to the runner
through, whose end the runner reads as `stop`. A shell's own pipe does pass through pasta there. Until the launcher speaks
another way, a runner on a computer with SELinux enforcing (Fedora's and AlmaLinux's default) starts without the box
and says so (`apps/server/runner/selinux.ts`), and the self-host setup installs nothing for it there.

## Addendum, 2026-12-05: Ubuntu 24.04 refused the box, and the setup said it had it

On a clean Ubuntu 24.04.5 server installed with `curl -fsSL https://talos.app/install | bash` ("only this machine",
the agents' computer and its tools accepted), the setup ended with `Installed for the agents: …, box` and the runner's
log said `box: not used (it didn't come up (Couldn't configure user mappings | clone: Operation not permitted))`.

**Cause.** `kernel.apparmor_restrict_unprivileged_userns=1`: an unprivileged program that no AppArmor profile lets make
a user namespace is moved to the `unprivileged_userns` profile, which denies the capabilities it needs to write its
`uid_map`. Ubuntu 24.04's `passt` package brings a profile for `/usr/bin/passt{,.avx2}` and none for `pasta`, the first
program of the box's chain. `/etc/subuid` and `/etc/subgid` already had the runner's user, and installing `uidmap`
changed nothing: neither bubblewrap nor pasta uses it here. Tried above and on this server, the box had passed because
that computer had profiles written by hand.

**Decisions.**

1. `--requirements box` adds `/etc/apparmor.d/talos-pasta` where the kernel holds user namespaces and no profile of
   the computer's names `pasta` (`packages/setup/src/box.ts`, shared with the setup; `box_apparmor` in
   `install-script.ts`): `profile talos-pasta /usr/bin/pasta{,.avx2} flags=(unconfined) { userns, … }`, loaded with
   `apparmor_parser -r`; one that doesn't load is removed and said. The sysctl is never changed. What pasta starts keeps
   the profile, so bubblewrap needs none of its own, and the agents' Chrome keeps its sandbox inside the box.
2. **What this allows**, said plainly: any user of the computer who runs `pasta -- <command>` gets a user namespace for
   it, and so does what runs inside the box. That is what the same computer allows without the restriction, for that
   one entry, and the shape of Ubuntu's own profiles for the programs that need a namespace. A profile tied to a copy of
   pasta only the runner's user could run was rejected: the copy would miss the system's security updates. Disabling the
   restriction for the whole system was rejected.
3. The setup's requirements check counts the box as missing while AppArmor refuses pasta (`pastaRefused`), so running
   the setup again on an install from before this repairs it. No line of the setup names the box as installed or already
   there.
4. **What the setup says comes from the box's own check.** Once the computer is up, a simple computer's setup runs
   `talos-runner box status --json` as its user (`on`, `running`, `reason`, `why`, `names`, `until`) and says the box is
   on only when the check passes and the runner that is up is in it. A box that works with the runner outside it
   restarts the runner once (`settleBox`). Otherwise the end says, in the run's language, why it stayed off and the
   command that turns it on (or the one that shows what is missing; under SELinux, that there is none yet), and the
   `--json` result has `box`. A runner that can't be asked reads as "couldn't be checked", never as on.
5. The runner says an AppArmor refusal as one, with the command (`box: not used (…)`, `box status`, and in one line at
   `service install` and `update`); `box status` also says the SELinux case as the start decides it; `box on` forgets a
   box put aside for failing.

**Existing installs** that only update keep the runner outside the box: the runner's user can't write AppArmor's
profiles. Its log and `box status` give the command, and running the setup again does it.

**Tried** on clean Ubuntu 24.04.5 virtual machines: before, the report above; the profile alone made the check pass and
the runner start with `TALOS_RUNNER_CONTAINED=1`; with the fixed setup, a clean install ends with the box on, it stays
on after a reboot, Chrome renders a page inside it with its sandbox, the private ranges stay refused and an ordinary
`unshare -Ur` stays refused; on the broken install, the printed command turned it on, and a second run of the setup did
too. Not tried: Ubuntu releases other than 24.04, a computer that already has a distribution's `pasta` profile, arm64,
and system mode (which has no box).

