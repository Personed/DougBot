# doug-0064: Commands as the computer's administrator, after one approval

Status: accepted, 2026-11-23. This instance's own.

## Context

An agent's commands run as its computer's own unprivileged user, and `sudo`, `su` and the like are refused in code
(ADR 0053 §3, `badActorReason` in `command-policy.ts`). When a step needed more (a script another system user owns, a
system service, a file under `/etc` or `/srv`), the Doug pasted a shell line into the chat for the owner to run on the
server. The owner wants the opposite: the Doug runs it, and asks for one approval button at most.

Letting the runner's user `sudo` anything would give every agent on that computer root without anyone's yes: the
command policy is a guard on text, not a wall. The approval has to be what opens the door.

## Decision

**`run_as_admin {script, timeout_seconds?, why}`** (`packages/engine/src/sandbox-tools.ts`) runs one bash script as root
on the agent's computer. It is offered only when the server has `ADMIN_COMMAND_KEY` and the agent's computer takes
commands. Every call is one approval card showing the script, whatever the agent's approvals level, and "Aprovar
sempre" never covers it (it is one of `asksByChoice`'s tools in `tools/gateway.ts`). It runs only from the approved
path, and only when the person who approved holds `control_computers` (owners do): the gateway now passes the
approval's decider as `ToolContext.approvedBy`, never from a call's input.

**The server signs the exact script.** On approval the engine makes a ticket (`admin-commands.ts`, `adminTicket`): the
computer's id, a random nonce, an expiry two minutes out, the timeout and the script, signed with HMAC-SHA256 under that
computer's key, `adminMachineKey` (HMAC of `ADMIN_COMMAND_KEY` and the computer's id). It writes the ticket to the
agent's folder and runs `sudo -n /usr/local/sbin/talos-admin <ticket>` as an approved command.

**The computer's administrator door checks it** (`scripts/host/talos-admin.py`, installed root-owned, run by sudo
with an empty environment): the ticket names a computer with a line in `/etc/talos/admin.key` (`<computer id> <key>`,
root, 0600), the signature matches that key, it is not expired nor dated far ahead, and its nonce was never used
(`/var/lib/talos-admin/used`, kept a day). Then it writes the script to a root-only file, runs it with `/bin/bash`
from `/`, no input, a fixed `PATH`, and its own process group stopped at the timeout, and passes the exit code back.
An agent on the computer can read a ticket but can't make or reuse one: the server's key stays in the server's
environment, and the computer holds only keys derived for its own ids.

**Setting a computer up is the owner's, once:** the door at `/usr/local/sbin/talos-admin` (root, 0755), the key lines
from `admin-key <workspace or computer id>` (`apps/server/src/main.ts`, `docker compose run --rm agentes admin-key …`)
in `/etc/talos/admin.key`, and one sudoers rule naming the door alone:
`<runner user> ALL=(root) NOPASSWD: /usr/local/sbin/talos-admin`. `scripts/host/install-admin-door.sh <compose folder> <workspace id>` does all of it as root, once. A computer without it answers
`ADMIN_DOOR_MISSING`, which tells the agent to say so in one line, never the command.

The right hand reads it in "# How you resolve" (docs/adr/doug-0041-doug-defaults.md, addendum 2026-11-23).

## Consequences

- One approval gives root for one script on one computer, so the card shows the whole script and the decider must
  control computers. The audit log keeps it as `machine.exec` with the script, prefixed `admin:`.
- A script has no terminal: a prompt is answered inside it (`printf 'confirmo\n' | …`).
- A server without `ADMIN_COMMAND_KEY`, or a computer without the door and its key line, works as before.
- Rotating `ADMIN_COMMAND_KEY` changes every computer's key: their lines are written again.
