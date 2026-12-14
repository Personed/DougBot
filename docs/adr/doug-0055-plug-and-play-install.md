# doug-0055: A self-hosted install that is plug and play

Status: accepted. This instance's own. 2026-11-21. Builds on ADR 0056 (the operator API), ADR 0060 (the usage report),
ADR 0035 (the phone app) and docs/adr/doug-0044-talos-official-repo.md.

## Context

TALOS opens to people outside the team. They get it two ways: a server the TALOS team provisions for a company from
its own management panel, which runs the installer over SSH with no one at a terminal, or a server they install
themselves with `curl -fsSL https://talos.app/install | sh`. Either way the owner then wants TALOS on their Mac or
Windows computer and on their iPhone, and the iPhone app is not in the App Store yet: it ships through TestFlight. Until
now the apps hid the phone part while no store listed it, the setup's end named no app to install, a provisioned server
had no way to keep its first account for the person it was made for, and the usage report still went to an address of
the project this instance comes from.

## Decision

**The iPhone app through TestFlight.** `IOS_TESTFLIGHT_URL` (default TALOS's public TestFlight link, `off` hides it)
reaches the apps in `GET /api/instance` as `testflight: { url, code }`, the code being the link's last part, which
TestFlight also takes typed. Configurações › Apps do TALOS shows an iPhone card while no App Store link exists: three
steps in the phone app's own words (install TestFlight, open the invitation or type the code, then in the app "Trocar",
"No seu servidor" and this server's address) and "Parear celular", the existing QR code that signs the app in on this
server. "Parear celular" itself offers the invitation where it said "Em breve".

**Once, on Início.** A single line, "Use o TALOS no Mac, no Windows e no iPhone", leads to that page. Following it or
closing it ends it on that browser (local storage, per person): it is a pointer, not a task, so it is not a row of the
right hand's checklist, which would need a stored step and the prompt's mirror of it.

**The setup's end.** Beside the App link and its QR code, the next steps name the iPhone app's TestFlight link and code
and the desktop app's download (`https://talos.app/download`), and `--json` returns them as `testflight` and
`desktopDownload`. The setup reads `IOS_TESTFLIGHT_URL` from `.env`, so `off` drops the iPhone part there too.

**Managed installs.** Two flags for whoever sets a server up for someone else, both safe to run again:
`--owner-claim <sha256>` writes `OWNER_CLAIM_SHA256` before the app's first start, so only the owner link handed to the
owner creates the first account (the end's first step says so); `--operator-port <port>` writes an
`OPERATOR_API_TOKEN` when `.env` has none (never printed: the panel reads it from `.env` over SSH) and a compose override
publishing the operator API on `127.0.0.1:<port>` only. The override's first line marks it as the setup's; one without
that line is the person's own and is never replaced.

**The usage report goes to TALOS.** `TELEMETRY_URL` defaults to `https://painel.talos.app/v1/report`. What the
report holds does not change (ADR 0060).

## Consequences

- When the App Store lists the iPhone app, its link goes into the web's `PHONE_STORES` and the TestFlight card steps
  aside; servers can turn it off earlier with `IOS_TESTFLIGHT_URL=off`.
- The default report address is a service the TALOS team runs; a server that should send elsewhere sets
  `TELEMETRY_URL`, and `TELEMETRY=off` still stops it.

## Addendum, 2026-12-03: what a first install runs into

- `--plan` no longer stops where a real run would for want of a terminal or of `--yes`: it says "A real run stops here"
  with the fix and shows the rest of the plan.
- Before the images are downloaded, the setup compares the free space on Docker's disk, as a container sees it (the
  same on Linux and inside a Mac's Docker virtual machine), with what the missing images take (about 6 GB on a fresh
  Docker 29). A machine that has the images is never stopped.
- On a Mac the installer checks for Compose too: with Colima it offers Homebrew's plugin; else it says what Docker
  Desktop, OrbStack and Colima each need.
