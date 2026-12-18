# 0279: Agent computers in Kiri containers

Date: 2026-12-14
Status: accepted

## Context

`MACHINE_PROVISIONING=server` put a whole workspace on one runner process of the server's host. That gave every agent a folder, and on Linux sometimes an operating-system user, but not a computer of its own. It also made the workspace's agents share one sleeper: one busy agent kept every other agent's computer awake.

Kiri is a Docker Engine API-compatible container runtime. On Linux it runs containers directly on the host kernel, with no Docker daemon and no virtual machine. A stopped container consumes no CPU or memory; starting one is milliseconds of container setup, after which the runner and its desktop still take their own short boot. Docker is therefore not the runtime agents need: Kiri's API is enough, and nothing in the agent computer depends on Docker itself.

## Decision

With `MACHINE_PROVISIONING=kiri`, every agent has a dedicated managed machine. Its row is the machine the agent already points at, with `machines.dedicated_agent_id` naming that one agent. The server starts one Kiri container for that machine; the container is the agent's computer. It carries the runner, the agent's workspace, its browser and its XFCE desktop. A named volume keeps the computer's state, so stopping the container does not wipe the agent's files or desktop session state.

A new dedicated machine is paired with the same single-use device-code flow as any managed computer. The server copies the code into the stopped container's writable home through the container archive API, in a tiny tar kept only for the upload. Unlike a bind mount, this also works when the server itself runs in a container, because no path inside that container is mistaken for one on Kiri's host. The runner reads and removes the file while pairing; later restarts use the runner token already stored in the computer's volume. The token never appears in a command line, image or environment variable.

Sleep and wake stay database-driven. `machine.wake_wanted`, runs, tasks, holds, browser handoffs and screen viewing make only their machine busy. For a dedicated machine, queued or running turns count only when they belong to its agent, so one agent never keeps another agent's container alive. After `SERVER_SANDBOX_IDLE_MS` without use the server writes standby and stops the container. A stopped container consumes no CPU or memory. When a message or a viewer wants the agent, `wantMachine` makes the machine busy and the reconciler starts the same container again. Kiri's container start is near-instant; the observed wake includes runner connection and desktop startup, which the existing wake wait already accommodates.

The shared `server` mode remains for installations that choose it. The rootless containers service agents may run inside their computer (ADR 0169) is a separate capability; this decision concerns the computer the agent itself lives in.

Agent computers are single-user runners, not system-mode runners. System mode assumes systemd is PID 1 so socket-bind rules and per-user resource scopes can be enforced; a Kiri computer's container starts the runner directly, and making systemd its init would work against the fast disposable-container model. Because each container holds one agent rather than a workspace of agents, the container boundary is the isolation boundary. The pairing grant marks a dedicated computer, and only there may desktop use run as the runner's user: the usual single-user refusal protects shared computers because the runner's user can read every agent's secrets, while a dedicated runner holds only its one agent's computer. For the right hand, this amends doug-0103 for dedicated computers only: a person's interactive screen on its one-user dedicated computer opens the shared seat instead of being refused as `not_system`. Personal seats still require a system-mode computer. The shared seat is safer here than on a shared workspace computer because no unrelated agent runs in the same container, though files and sign-ins in it remain shared by the workspace's conversations with the right hand.

## Consequences

- Machine rows may now be many managed computers per workspace, so the old one-managed-machine partial unique index applies only to the shared workspace computer (`dedicated_agent_id is null`). A second partial unique index makes one dedicated computer per agent.
- A dedicated computer's first hello never adopts every unassigned agent in the workspace; it belongs only to its agent. The shared managed computer keeps the older adoption behavior.
- The official image originally contained the runner, XFCE/TigerVNC, Chromium and basic development tools, so the server image doubled as the Kiri computer image. ADR 0280 replaces that consequence with a separate minimal computer image using Obscura; the dedicated-container boundary and sleep/wake model here are unchanged.
- Operators must expose Kiri's socket to the server and choose a `KIRI_SERVER_URL` the containers can reach. In a containerized install this is normally the installation's public URL or the host gateway.
- Idle resource use is zero at the container level. Kiri itself and the server still consume their own resources, and disk state remains allocated so the computer can resume quickly.

## Lifecycle ownership and deadlines

The launcher labels both the Kiri container and its named volume with the
installation, organization, and machine. The installation label is a
purpose-specific HMAC, not the master key; installations sharing a daemon
must use different master keys. Before reusing an existing name or performing
a lifecycle change, the launcher checks ownership and uses the inspected
container id for mutations. Resources made by older builds without the
installation labels are not adopted or deleted automatically. Preserve and
review those resources before enabling the updated launcher on an existing Kiri
installation; no automatic data migration or labeling is attempted.

Socket calls run asynchronously with a connect and request deadline. An
unreachable daemon is different from a stopped computer, and a failed stop is
not reported as completed. Shutdown only stops this installation's matching
runners, with bounded parallelism and an overall budget; it does not stop the
Kiri daemon or touch other installations' resources.
