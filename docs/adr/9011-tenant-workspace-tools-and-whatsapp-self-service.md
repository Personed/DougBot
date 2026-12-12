# 9011. Tenant workspace tools and WhatsApp self-service

Status: accepted

## Context

TALOS already has the primitives a small multi-tenant deployment needs: every organization is a tenant, each agent has an isolated folder on its computer, browser control runs on demand through the agent's machine, server-hosted workspace computers sleep while idle, and the native whatsmeow gateway already keeps more than one WhatsApp instance in its embedded SQLite database. Two product gaps remained:

- models sometimes answered that screenshots, page inspection or file work were impossible because the capabilities text did not name those abilities in the words people use;
- connecting WhatsApp required the full connector UI, although a self-service tenant onboarding flow needs only "show my QR" and "is my number connected".

A tenant-facing API must not weaken the workspace boundary. A QR code, session token, workspace file or shell command of one organization can never be read or executed through another organization's id.

## Decision

### Workspace tools

`take_screenshot` is a browser-scoped tool distinct from `browser_screenshot`: it takes a full HTTP(S) URL, opens it on demand through the agent's existing machine browser, waits through the normal browser-settling path and writes a PNG inside the agent's own workspace folder. It does not start a permanent browser daemon in the server process. The machine runner owns browser lifetime, and server-hosted machines still sleep under ADR 0161 when idle.

A server-hosted runner can be inside a container whose Chromium cannot start with its ordinary sandbox. For a public URL-only screenshot this must not become another "I cannot do that" answer: when the computer's own browser fails before the page opens, `take_screenshot` falls back to the server's already-existing headless browser boundary (ADR doug-0062), captures an unannotated PNG there, and writes the bytes back through the same machine sandbox write operation. The fallback never handles an explicit `computer` or shared browser profile, and its result tells the agent that the server browser has none of the computer's sign-ins. It is still on demand: the server browser proxy and command whitelist apply, profiles close after their normal idle timeout, and no Chromium is kept running only to offer the tool.

`execute_bash` is a deliberately narrow shell alias over the existing `run_code` machine boundary rather than a new execution service. It always runs bash with a 15 second timeout and prepends a 256 MiB per-process address-space ceiling (`ulimit -v 262144`) where the platform shell supports it. Path isolation, runner command policy, approvals, audit, Vault-key handling and output neutralization stay exactly those of `run_code`. `read_file` and `write_file` remain the existing workspace-isolated file tools; they are not reimplemented.

The capabilities prompt is generated from the tools actually granted. When these names are present it now explicitly says that `take_screenshot(url)`, `execute_bash(command)`, `read_file` and `write_file` are real capabilities and must be used instead of refusing screenshot, page-inspection or file tasks. This is a narrow capability-description change, not a change to the agent's reasoning loop or task-specific prompts.

The canonical server-hosted workspace layout remains the machine architecture's layout, `<SERVER_SANDBOX_DIR>/<orgId>/agents/<agent-folder>` (on Vertra, under `/app/data/sandboxes`). The launcher also gives its runner the sibling tenant-alias root derived from that sandbox root (on Vertra, `/app/data/tenants`). When the runner first uses an agent folder it creates one symlink at `<tenant-root>/{orgId}/workspace/{agentId}` pointing at that canonical folder. Thus the persistent operator path requested for a screenshot is literally `/app/data/tenants/{tenant_id}/workspace/{agent_id}/` on Vertra, without a second copy of the files or a second isolation boundary. The API and tools still expose only agent-relative paths inside the canonical workspace; the alias is operator infrastructure, never a way for a tool input to cross tenants.

### WhatsApp self-service

The organization id is the tenant id. Two cookie-session routes are mounted outside the full `/api/app` surface:

- `GET /api/whatsapp/pair`, with optional `tenant_id`, creates the tenant's first non-Meta whatsmeow account or reconnects a disconnected one, binds a newly created account to the workspace's right hand, briefly waits for the first asynchronous QR event and returns the tenant view;
- `GET /api/whatsapp/status`, with optional `tenant_id`, returns `DISCONNECTED`, `PAIRING` or `CONNECTED`, plus a fresh base64-PNG data URL when whatsmeow has one.

Omitting `tenant_id` is allowed only when the signed-in account belongs to exactly one workspace. Otherwise the route requires the explicit tenant id. Both routes require `manage_connectors` in that organization; they never infer access from possession of a QR or gateway token.

The gateway remains multi-instance and stores whatsmeow session state in its embedded SQLite database (`/app/data/whatsapp.db` in the unified Vertra service), which the user-facing persistence requirement explicitly allows. The TALOS database stores only the organization-scoped account row, including encrypted instance credentials. The webhook path does not trust a tenant id supplied by the network: it resolves the organization through the authenticated gateway `instanceId` and timing-safe instance token, then the account's configured agent handles the message. Self-service pairing only chooses that initial agent; later changes in the full WhatsApp settings are authoritative.

### Agent Tela

The agent page has a real `screen` tab labeled Tela. It reads two owner/admin-only workspace endpoints:

- `GET /api/app/organizations/{orgId}/agents/{agentId}/workspace` for machine state, recent terminal tasks, workspace files and the newest screenshot path;
- `GET /api/app/organizations/{orgId}/agents/{agentId}/workspace/file?path=…` for one image or UTF-8 text file, capped before transfer.

When the server-hosted machine is in standby, the tab shows a clean resting state saying it wakes on messages or tasks. While a runner is offline or sleeping, the server reads the persistent server-hosted workspace directory directly; while it is online, file reads go through the machine provider so connected computers use the same runner-enforced workspace boundary. Hidden dotfiles are not listed, symlink escapes are resolved away, text is capped at 768 KiB and images are returned as base64 only through this authenticated API.

## Consequences

- Agents can truthfully use screenshot, shell and file capabilities without any always-on Chromium or Python service in the TALOS process. A public screenshot can also survive a container Chrome that cannot start, while signed-in page work still belongs to the computer browser or the person.
- `execute_bash` is intentionally less flexible than `run_code`: long-running or memory-heavy work still belongs in `run_code` or `start_task`.
- The tenant QR flow is small enough for an onboarding frontend, but it is not public or unauthenticated. Cookie session and organization permission rules still apply. Because the product contract explicitly makes `pair` a GET, that route is deliberately narrow and non-destructive: it may create the first account row or reconnect a disconnected instance, but it never rotates credentials, unlinks a connected number or overwrites a later agent choice. A future API revision should prefer POST for that action while keeping GET for `status`.
- Keeping one whatsmeow SQLite database avoids one SQLite file per tenant inside the Go service. Tenant isolation is enforced by instance credentials and organization-scoped server queries rather than by file layout.
- Tela is a workspace/machine view, not the Drive. It can show files the Drive never imported, but only owners and admins may read them because machine workspaces can contain operational output.
- The tenant-spelled workspace path is a symlink view, not the canonical physical layout. Existing workspaces keep their current folders and gain the stable tenant path lazily on first use after the upgrade.
