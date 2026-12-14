# 9014. Strict multi-tenant isolation

Date: 2026-12-13
Status: accepted

## Context

TALOS on Vertra Cloud is one process and one embedded SQLite database serving many independent workspaces. A hosted
agent can read files, run commands, use a browser and connect MCP tools. In that shape a bug in one layer must not
become a cross-tenant data leak, and user-controlled code must never execute on the host that also holds every other
tenant's database and files.

TALOS calls the tenant boundary `org_id` in code; the deployment documentation's `tenant_id` is the same boundary.
Existing model/provider credentials already used authenticated envelope encryption, and the server browser already
blocked non-web schemes and private network addresses. Those pieces were necessary but not sufficient: code execution
could still fall back to a server-hosted computer, agent files had no single strict root, infrastructure MCP servers
were ordinary workspace connectors, and whatsmeow's session database kept cryptographic session material readable by
anyone with the volume.

## Decision

### Tenant boundary and sensitive data

Every tenant-owned row remains under `org_id`; queries that resolve an object by id first resolve it inside the
caller-selected organization, and updates stay scoped to that row. High-risk cross-references must be checked in the
same organization before they are written. Composite tenant-owned foreign keys remain the preferred shape where the
schema already has them. WhatsApp's older relationships name only a primary key, so SQLite tenant-ownership triggers
now reject cross-tenant `agent`, account, chat, CRM-contact, quick-reply and group-configuration references on both
insert and update without rebuilding live tables; application write paths still prove ownership first.

Application secrets continue to use AES-256-GCM envelope encryption under the installation secret (`TALOS_SECRET`,
canonicalized to `AGENTES_SECRET`). WhatsApp session-store secrets are encrypted separately by the gateway: sensitive
whatsmeow cryptographic columns use AES-256-GCM, random nonces, and `whatsmeow|<table>|<column>` as associated data.
The gateway derives a purpose-specific key with HKDF. On Vertra the server passes only this derived
`WHATSAPP_STORE_KEY` to the embedded gateway, not the installation master secret. Existing plaintext rows are sealed by
an idempotent startup migration; the three upstream fixed-length `CHECK` constraints that assumed raw key bytes are
rebuilt because encrypted values are intentionally larger than raw keys.

### Remote execution

`REMOTE_SANDBOX=e2b` is strict hosted mode. It requires `E2B_API_KEY`, is invalid together with
`MACHINE_PROVISIONING=server` or `HOST_COMPUTER_TOKEN`, and makes script/terminal execution exclusive to short-lived
E2B sandboxes. Even when a user has a connected computer, `run_code`, `execute_bash` and skill-script execution do not
run there in this mode; connected computers remain for their explicitly user-owned browser/computer use, never as the
server-side script executor. Every sandbox is opened with the run's tenant and agent ids and closed in `finally`.
Files inside it are temporary; persistent results must be written through the tenant file workspace or Drive.

### File workspace jail

Persistent agent file operations are virtualized under `AGENT_WORKSPACES_DIR` (on Vertra,
`/app/data/workspaces`). The effective jail is stricter than the tenant root: `<root>/<org_id>/<agent_id>`. Paths must
be relative, use forward slashes, contain no `..`, NUL, backslash, drive letter or absolute prefix, and are opened
without following symlinks. Directories are created `0700`, writes are atomic, listing/reading/writing enforce quotas,
and an agent of tenant B receives only an empty/not-found view of tenant A's tree. In strict hosted mode these
persistent file tools remain available even when a legacy connected-computer id exists; script-file operations inside
E2B are temporary, while `file_read`/`file_write`/`file_list` are the durable tenant-jailed file operations.

### Browser network boundary

Browser pages are web pages only: `http:` and `https:`. `file:`, `data:`, `javascript:`, browser-internal schemes and
credential-bearing URLs are refused. Browser traffic resolves once and connects to the checked address; loopback,
localhost, link-local metadata addresses such as `169.254.169.254`, RFC1918/internal networks and reserved addresses
are refused so DNS rebinding cannot turn a public name into an internal target.

### Infrastructure MCP servers

The hosting provider's control plane is not a normal workspace connector. `https://mcp.vertracloud.app/mcp` (exact
host only) and the Vertra preset are infrastructure connectors. They appear in catalogs, connection lists and runtime
tool registries only for the installation's pinned owner or the configured `TALOS_ADMIN_EMAIL`, and only inside an
organization where that person is a member. Workspace owners and workspace administrator roles alone are deliberately
not enough, because the control plane can affect the deployment every tenant shares. Standard users cannot connect,
refresh, rename, move, revoke, take them off agents or invoke them; direct lookup of another person's infrastructure
connection is indistinguishable from not found. Agent-access trees, matrices and legacy scope listings hide their
connections and grants. An access save or legacy scope replacement by someone who cannot see them preserves the
existing infrastructure grants unchanged instead of silently stripping them, and infrastructure grants sent by that
person are removed before validation. Routines and unattended runs never act as their creator merely because the
creator is an admin.

## Consequences

A Vertra deployment can run many tenants without giving tenant-controlled code a shell on the host. Losing a workspace
volume still does not expose WhatsApp session keys, because the session store is encrypted at rest. The strict mode
needs the external E2B service; this is deliberately a remote ephemeral execution boundary, not another daemon in the
TALOS host. Connected-computer convenience is narrower in strict mode for script execution, but browser/computer use
and self-hosted non-strict modes are unchanged.

Correctness is defense-in-depth: tenant-scoped writes, ownership validation before relationship writes, composite
keys where the schema already supports them, SQLite ownership triggers for WhatsApp's legacy single-column references,
and integration tests that read the API as a second tenant. Future schema changes should prefer composite
tenant-scoped foreign keys whenever a table is rebuilt for another reason.
