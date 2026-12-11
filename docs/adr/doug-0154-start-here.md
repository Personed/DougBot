# doug-0154: Start on this computer, move to a server when it matters

Status: accepted, 2026-12-08. This instance's own. Changes the desktop app's first run (docs/adr/doug-0104-desktop-electron.md)
and the words of docs/adr/doug-0060-animations.md's hosting choice.

## Context

The same complaint keeps coming back: people don't know where TALOS should run. The desktop app's first screen asked
"where is your workspace?" before anything else, with three doors (this computer, a server of one's own, an account on
TALOS's site). People picked the wrong one, or installed TALOS on their own computer and found their agents and
routines stopped when it slept. Others rented hosting that can't run it. Nothing told them, at the moment it mattered,
that a computer that sleeps stops the agents, and what to do about it.

OpenDoug's first run solves the same problem with one screen that starts at once on the computer, and a notice later,
"Routines stop when your computer sleeps", with the two places side by side and a way to move. We take that flow, with
TALOS's own design system and words.

TALOS is self-hosted (docs/adr/doug-0060-animations.md, addendum 2026-12-05): nothing here creates a server for
anyone or offers TALOS's site as the place to sign up.

## Decision

**The first screen starts here.** When the desktop app can run the server on this computer and no other mode was asked
for, its first screen is "Monte seu time de IA." (`desktop.start`): the name, email and password of the owner, the
usage switch and **Começar**, which starts the server on this computer as Run here always did (`RunHere` with `first`
in `apps/desktop/src/windows/FirstRun.tsx`). Under it, two quiet ways out: "Já tem um servidor? Entrar pelo endereço"
(the Connect screen) and the sign-in on TALOS's site for whoever has an account there. Reaching the computer from the
phone through Tailscale left this screen and stays in Preferências › Servidores. Adding a server from inside the app
(`welcomeMode` `add`) keeps the old choice of three.

**The server knows it runs on a person's computer.** The desktop app's native server (`apps/server/src/native.ts`,
`ownHostsOnly: true`) sets `personalComputer` on `GET /api/instance` (`AppDeps.personalComputer`, from `start.ts`).
Nothing else changes with it: it is only what the apps say.

**The notice at the right moment.** Once there are routines on such a server, Rotinas shows "Suas rotinas param quando
este computador dorme" (`apps/web/src/components/SleepsNotice.tsx`, words `routines.sleeps`): this computer, stopped
when it sleeps, beside a server that never does, then **Levar para um servidor** (the help page on installing on a
server, for now) and **Agora não**, which hides it for good in that browser.

**The words agree.** The phone's "no workspace" line, the guide for invited people, the help page on running on your
computer and the installer's `--native` answer now say the same: the app starts TALOS on this computer, it stops when
the computer sleeps, a server keeps the agents working at any hour. None of them sends people to make an account on
TALOS's site.

## Next (not in this change)

- **One command to move.** "Levar para um servidor" will give a single command tied to the account (an
  `--owner-claim` the app made, as the installer already accepts), so the installer asks nothing. The installer reports
  its address to a meeting point on TALOS's site, keyed by the claim; the app waits there and opens
  `<address>/owner#claim=…` by itself. The meeting point only passes an address along: it hosts no one's server and
  keeps nothing past the claim's life. A server with no domain needs a public address first, a tunnel or a domain.
- **The phone finds the servers.** Signing in on the phone lists the servers the account owns, from the same meeting
  point, instead of asking for an address or a QR code.

Both need the meeting point's own decision before they are built.

## Consequences

- A new person on a Mac or Windows PC is running TALOS in one screen, and learns about sleep when they have something
  that sleeps with it.
- The server choice is still there for whoever has one, one link away.
- Tests: `apps/desktop/test/first-run-here.test.tsx` (the first screen), `apps/server/test/personal-computer.test.ts`
  (the flag), `apps/web/test/sleeps-notice.test.tsx` (the notice).
