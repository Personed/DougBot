# doug-0073: Agents use a person's internet, brought from the original project

Status: accepted (2026-11-27) · This instance's own · Ports ADR 0237 (agents use a person's internet) and its
amendments of 2026-11-26 (no daily cap) and 2026-11-27 (self-hosted servers)

## Context

Some sites answer only visitors from their own country, or treat a datacenter address as a robot. The original
project lets a person's own computer lend its connection: the workspace's computer, and on a self-hosted server this
server's own computer and its reads of web pages, open websites through it, so sites see that person's location
(ADR 0237, copied here as `docs/adr/0237-agents-use-a-persons-internet.md`). TALOS runs mostly self-hosted, on a
VPS used from the desktop app on someone's own computer: exactly the case the 2026-11-27 amendment is for.

TALOS's main left the original project on 2026-11-10, so the feature is brought by hand, not merged, and three
things differ from the original.

## Decision

Everything in ADR 0237 and its two amendments holds here, with these differences:

1. **Columns through `EXTRA_COLUMNS`, not migrations.** The original adds `machines.egress_share`, `egress_share_at`
   and `egress_via` (migration 0350), notifies owners of computers paired before (0351) and adds `egress_lent_at`
   (0365). TALOS's numbered migrations stay the original's, so these go in `EXTRA_COLUMNS`
   (`packages/db/src/client.ts`): the first three columns in one `DO` block that also runs 0351's insert
   (`EGRESS_SHARE_NOTICE`) once, when the columns are added, and `egress_lent_at` as `ADD COLUMN IF NOT EXISTS`.
   The Drizzle schema (`packages/db/src/schema/machines.ts`) says the same.

2. **The self-hosted notice runs at every start, guarded by a column.** The original tells the owners of lending
   computers on a self-hosted server through a start task that runs once (`once: true`). TALOS has no such task,
   so the same `DO` block adds `machines.egress_notice_due`, true for every person's computer paired before the
   columns existed, and `noticeLendingComputers` (`packages/engine/src/devices.ts`), called off the boot path where
   the server lends, notifies only those computers, clears the column as it reads it, and skips any computer whose
   owner was already told (0351's insert, in a workspace with its own computer). A later start tells nobody again.

3. **Protocol numbers.** The original's `EGRESS_SHARE_PROTOCOL` is 81 and `EGRESS_PROXY_PROTOCOL` 95, after
   protocols TALOS doesn't have. Here they are 70 and 71, the next free numbers after TALOS's 69. Nothing from
   the original's protocols 70 to 94 is brought: the runner's `stream.starting`, task limits and problem reports
   that sit beside the original's hunks are left out.

The rule for where lending is on stays the original's: `setServerLending(config.MACHINE_PROVISIONING !== "external")`
at boot (`apps/server/src/start.ts`). Every server lends to its own computer, to a computer marked the workspace's
with its own switch off, and to its own reads of web pages; a server whose computers a provisioner makes lends only to
each workspace's managed computer.

The apps follow the original where TALOS has the same screen: the switch on a computer's page (web, phone), Let it
join and `/conectar` saying it lends, the inbox's once-only notice with Turn off, and the borrowing computer's line
naming the lending one (its owner on the name's tip). The desktop app has no "Let the whole workspace use it" switch
after pairing, so its internet row shows in a card of its own on the pairing's last screen (`InternetCardFor`, beside
Prepare on a Mac) and in Preferences › This Mac. The country beside the way out shows only once it was seen on the
route the agents take now (`egressOnRoute`), as the original's fix of 2026-11-27.

## Consequences

- A desktop app and runner from this version are needed on both sides: older ones keep their usual way out.
- `SELF_HOSTING.md` explains what goes through a lent connection and what never does.
- The original's later fixes to these files can be brought the same way; the column differences above stay.

## Addendum 2026-11-30: a failing lender never takes the server's internet away

On this instance's own server, a person's Mac lent its internet and its runner then answered `not_found` to every
dial. The borrowing computer's loopback proxy (`startEgressProxy` in `apps/server/runner/egress-relay.ts`) treated
`not_found` as "no such site" and failed the connection, so every agent on the server lost the web (`504`) while the
Mac itself was online. Now a `not_found` from the lender is tried once more this computer's own way (the fixed IP, then
direct): if that reaches the site, the lender is the one failing and connections stay direct for `EGRESS_QUIET_MS`, as
after "nothing lent"; if it doesn't, the connection fails as before.
