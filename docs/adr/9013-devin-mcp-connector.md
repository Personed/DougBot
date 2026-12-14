# 9013. Devin as a first-class MCP connector

## Status

Accepted (2026-12-13).

## Context

People who already pay for Devin need to use that plan from TALOS. Devin is not an OpenAI-compatible model
provider: it runs asynchronous software sessions, exposes them through its own API and MCP server, and bills the
connected account's allowance or credits. Treating it as a model would both fail technically and hide the cost of
starting work.

Devin's protected MCP resource metadata points at the authorization server `https://api.devin.ai`. That server
supports authorization-code OAuth with PKCE and Client ID Metadata Documents (CIMD), but no dynamic-client
registration endpoint. Personal access tokens can also authenticate as Bearer tokens; a personal token may need the
organization id in `X-Org-Id`.

## Decision

1. **Devin is a first-class remote MCP preset, not a model provider.** The catalog lists the official
   `https://mcp.devin.ai/mcp` server under Development. Its tools reach agents through the ordinary MCP connector
   path: organization-level encrypted credentials, per-agent scopes, connector audit and the Tool Gateway.
   `app.devin.ai` is registered in the connector-first site map, so an agent asked to operate Devin in a browser is
   offered the connector instead of a fragile manual sign-in.
2. **CIMD is offered for Devin without an operator setting.** `https://api.devin.ai` is a first-class trusted CIMD
   issuer. On a public HTTPS installation, TALOS uses its `/oauth/client-metadata.json` document as the OAuth
   client id. `MCP_CIMD_ISSUERS` remains the operator-controlled list for additional issuers. CIMD still refuses a
   non-HTTPS redirect origin, so localhost and private-IP installs use an API key. Trust is issuer-level, as the
   operator list already is; every authorization still carries the RFC 8707 `resource` of the MCP server being
   connected. That resource is the server's canonical address, never a different identifier its metadata could name.
3. **Personal access tokens may carry `X-Org-Id`.** The Devin connect form keeps the existing advanced request
   headers control available even though Devin is a listed one-click server. Header values are sealed with the rest
   of the connector secret, are sent only to the MCP server, and are never returned to clients.
4. **Metered session control is approval by default.** The preset names `devin_session_create`,
   `devin_session_interact`, `devin_schedule_manage`, `devin_automation_manage`, `devin_review_manage` and
   `devin_code_scan_manage` as costly tools. Whatever annotations Devin sends, they are suggested as approval and
   remain sensitive because one call can create, schedule, trigger or steer metered work in the connected plan. The
   Tool Gateway applies the same lock at runtime, so a connection classified by hand before this preset cannot keep a
   stale free level. Read-only session search, event inspection, gathering and organization-listing tools follow the
   normal MCP classification.
5. **The privacy documentation says what leaves the installation.** Prompts, titles, tags, messages and other tool
   arguments are sent to Devin only when a person or an authorized agent uses the connector. Devin is documented as
   consuming the connected account's allowance or credits.

## Consequences

- A workspace can delegate implementation work to Devin while keeping model selection, reasoning and prompts inside
  TALOS unchanged.
- OAuth is the simplest path on production HTTPS deployments. API keys remain necessary for localhost, private
  networks, service users and automation.
- Because Devin’s management tools mix reads and commands in one tool (`session_interact`, `schedule_manage` and
  the automation/review/scan managers), even their read actions require approval until Devin exposes finer-grained
  tools or TALOS classifies by input. This is deliberate: the safer default is not to let an agent spend plan quota
  silently.
- Adding another CIMD issuer still requires an explicit operator setting or a reviewed first-class entry; this ADR
  does not open CIMD to arbitrary issuers.
