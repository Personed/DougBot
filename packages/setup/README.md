# @talos/setup

The self-host setup for [TALOS](https://github.com/TALOSAPP/talos), the open-source
workspace for people and AI agents. One command takes you to a running instance: by default on this
machine only, at `http://localhost:3000`; on your Tailscale network, at
`https://talos.<your-tailnet>.ts.net` with a real certificate and no domain or open port; or on a
public domain.

This package isn't published to npm. The way to run it is the installer, which downloads this setup
from the server it came from:

```sh
curl -fsSL https://talos.app/install | sh              # asks for what it needs
curl -fsSL https://talos.app/install | sh -s -- --plan # prints the plan, changes nothing
```

It and the installer speak Brazilian Portuguese or English: `--lang pt|en`, else `TALOS_LANG`,
else the computer's locale (`LC_ALL`, `LC_MESSAGES`, `LANG`), and Portuguese when the locale names no
language. Its words are in `src/text/` (the same keys in both; a test holds them together).

It needs Docker with Compose 2.23.1 or newer. The installer adds what's missing and runs this setup
with Bun, no Node.js needed (a Bun of its own in the setup's folder, when the computer has none). The
installer's `--plan` (`--dry-run` too) is its own plan and doesn't run the setup. The setup writes
and starts nothing until its last question is answered: for its plan, stop it at its first question
(Ctrl-C), then run the setup command the installer printed again with `--dry-run` (with `sudo` if
the installer ran itself again with `sudo`).

The same setup also ships in the app's image:

```sh
docker run --rm -it --user "$(id -u):$(id -g)" -v "$PWD":/work -w /work ghcr.io/talosapp/talos:latest setup
```

## What it does

It looks at the current directory first and fills in only what's missing, so running it again is
safe. A `PUBLIC_URL` of your own (nginx, a tunnel) stays as it is, and choosing another way in
removes the old one's container.

1. **Docker:** checks Docker and Compose, and says how to install what's missing.
2. **How people reach it:** Tailscale (private HTTPS on your tailnet), a public domain (Caddy with a
   Let's Encrypt certificate, on ports 80 and 443), or this machine only (the default).
3. **Tailscale:** on a terminal, Enter shows a sign-in link and its QR code; an auth key or an OAuth
   client secret works too, and is what installs with nobody at the console need. When MagicDNS or
   HTTPS certificates are off in the tailnet, it says so with the link and waits. A Tailscale that
   doesn't come up (nobody signs in, a refused key, no certificate) leaves TALOS up on this machine
   only, or by the way in from before, and says how to try again.
4. **`.env`:** writes it readable by you only, with every secret generated, and keeps what's
   already there.
5. **Email** for invitations and password resets, optional: an SMTP server or a Resend-compatible
   API.
6. **The agents' computer:** this machine, by default where it can be (Linux as root with systemd built
   with `BPF_FRAMEWORK`, apt-get and 4 GB of memory or more, each agent a user of its own with a screen; on
   Linux without `BPF_FRAMEWORK`, such as Ubuntu, simple mode: every agent as one user, `agentes`, without
   sudo; a Mac, agents working as you with a browser, Claude Code and Codex, commands on unless you say no).
   Then **what the agents need there**: it checks for their browser (Google Chrome, or Chromium on ARM), the
   packages for their screens, Claude Code and Codex, says what's there, and asks once whether to install
   what's missing (yes by default; `--requirements all|none|<list>` answers for all). In simple mode, once the
   computer answers, it says whether the agents' box is really on (`talos-runner box status`), and otherwise why
   and what to type.
7. **Usage statistics:** whether to send anonymous usage statistics to TALOS (yes by
   default), written to `.env` as `TELEMETRY=on|off`.
8. **Start:** downloads `docker-compose.yml` when the directory has none, runs `docker compose up -d`,
   waits for Tailscale, the HTTPS certificate and `/api/health`, writes `PUBLIC_URL` from the
   address Tailscale gives the server, and sets up the agents' computer.
9. **The end:** the address, the link that opens the TALOS phone or desktop app on it with its QR code
   (for an https address), and what to do next.

## For scripts and AI agents

Every answer is a flag or an `TALOS_SETUP_<OPTION>` variable (`--tailscale-key` is
`TALOS_SETUP_TAILSCALE_KEY`). With `--json` nothing is asked, stdout gets one JSON object (the
address, the app link, health and next steps, or the failed check and its fix), and progress goes to
stderr.
The sentences come in the run's language (`--lang en` for English); the keys and each failure's
`check` are the same in both.
Without a terminal, answers are read from stdin one per line, and an empty line or the end of the
input takes the default.
`--typesafe-key` (or `TALOS_SETUP_TYPESAFE_KEY`) adds your TypeSafe key for Jev after checking
it. Without it, the app asks the owner after setup.

```sh
curl -fsSL https://talos.app/install | TALOS_SETUP_TAILSCALE_KEY='tskey-client-…' sh -s -- --yes --network tailscale --email skip --json
```

`--yes` lets the installer add what's missing without asking; its own lines go to stderr.

Exit code 0: done; 1: a check failed; 2: a wrong option.

The guide, with the phone app, backups and upgrades: https://talos.app/docs/install-on-a-server. The full reference, with a
runbook for agents and troubleshooting, is `SELF_HOSTING.md` in the TALOS repository.

## License

MIT. TALOS itself is AGPL-3.0-only.
