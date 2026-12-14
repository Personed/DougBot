# doug-0136: Guardrails and governance

Status: accepted (2026-12-05). This instance's own; builds on approvals levels (ADR 0173), autonomy brakes (ADR 0131), run authority (ADR 0053), the audit log, usage caps (docs/adr/doug-0134-usage-caps.md) and the workspace standing (ADR 0056, ADR 0079).

## Context

A workspace's administrators need one place to answer "what may our agents do, and what did they try?" and one switch to stop them. The pieces exist but are scattered: approval levels per agent, "Aprovar sempre" rules, brakes, isolated channels, separate operation, usage caps, the audit log. There is no deterministic way to keep agents off a web domain, to keep outbound email and WhatsApp to known recipients, to demand an approval for a kind of action whatever an agent's level says, or to stop personal data (CPF, CNPJ, cards, PIX keys) from leaving in a tool call.

There is also no kill switch of the workspace's own. The standing (`standing.ts`) pauses or suspends a workspace, but it belongs to the operator and the billing service: a workspace's people must never be able to lift it, and it is too blunt for "stop the routines tonight".

TALOS runs on PostgreSQL alone, keeps instance-specific columns out of the numbered migrations, and never shows a person what their permissions hide (someone else's own connection, a private agent).

## Decision

### One policy object per workspace (`organization_settings.guardrails`)

- `organization_settings.guardrails jsonb NOT NULL DEFAULT '{}'::jsonb`, added by `EXTRA_COLUMNS` (`packages/db/src/client.ts`) and declared in `packages/db/src/schema/agents.ts`. `{}` reads as every guardrail off, so a workspace that never opens Governance works exactly as before.
- `packages/engine/src/guardrails.ts` owns it: `WorkspaceGuardrailsConfig`, `DEFAULT_GUARDRAILS`, the tolerant reader `normalizeGuardrails` (null, partial or malformed JSON reads with the defaults; lists are cleaned, deduplicated and capped), the patch schemas, and `getGuardrailsConfig`, cached in `caches.orgs` under `<orgId>:guardrails` and dropped by every write.
- Writes lock the row (`select … for update`, made when missing) so the policies and the pause never overwrite each other.
- Limits: 100 domains, 100 email domains, 100 WhatsApp numbers or prefixes, 50 tools, 50 custom DLP terms of at most 80 characters, a pause reason of at most 300. Pasted entries are normalized: a URL keeps its host (scheme, credentials, port, path dropped), an email address its domain, a phone number its digits. An entry that normalizes to nothing is a validation error naming it.

### The kill switch (`pause`), apart from the standing

- `pause.autonomy` stops work nobody is waiting on: routines, webhooks, agents' own and handed-off work (`personWaiting: false`, the run authority of ADR 0053). A person's conversation goes on.
- `pause.allAgents` stops every agent. `pause.agentIds` stops chosen agents.
- `checkGuardrailPause(db, orgId, { agentId, personWaiting })` answers with the scope (`all`, `agent`, `autonomy`) and the reason, or null; the run's error is `guardrail_paused` (`GUARDRAIL_PAUSED_ERROR`).
- `setWorkspacePause` (`configure`) and `setAgentPaused` (owners and administrators, or who manages that agent: `managesAgent`, ADR 0085 addendum of 2026-11-17) write it, audited as `guardrails.pause_changed` and `guardrails.agent_pause_changed`. With `cancelRunning`, what is running in the pause's scope stops now, as the person who paused (`stopRun`, "Stopped by …"); a run that ended meanwhile is skipped.
- Strictly independent of `standing.ts`: nothing in guardrails reads or writes `organizations.standing`. An administrator can neither lift nor place an operator's or the billing service's hold here, and lifting a hold leaves the workspace's own pause as it was.
- A workspace reset (ADR 0201) keeps the policies and the workspace pause and empties `pause.agentIds`, whose agents it erased.

### Deterministic policies the Tool Gateway applies

- **Domains** (`domains.mode`: `off`, `denylist`, `allowlist`): where agents browse and fetch. `acme.com` covers its subdomains, `*.acme.com` only them (`domainMatches`).
- **Outbound recipients** (`outbound`): email domains and WhatsApp numbers or prefixes, each with its own mode.
- **Mandatory approvals** (`requireApproval`): categories (`external_send`, `delete`, `deploy`, `code_exec`, `browser_act`, `financial`) and tool names that always open an approval card. `overrideNeverAsk` makes them hold for agents whose Approvals are "Nunca perguntar" too; without it those agents keep their level (ADR 0173).
- **DLP** (`dlp`): detectors for CPF, CNPJ, cards (checksum-validated), email, Brazilian phones, PIX keys and custom terms, on outbound calls or all tools (`scope`), with `mode` `audit` (record only), `approve` (a card first), `block` (refused) or `redact` (the matches masked before the call). What is recorded is the detector and the action, never the matched text.
- A refusal is written as the call's `data.refusal` and the audit's `details.refusal`: `guardrail_paused`, `guardrail_domain`, `guardrail_outbound`, `guardrail_approval`, `guardrail_dlp` (`GUARDRAIL_REFUSALS`); a DLP detection carries `details.dlp.action`.
- These are code, not a model's judgment: a policy never depends on what an agent or a page says.

### Governance in Settings, and the audit

- Settings › Governance shows to anyone with `configure`, `manage_agents`, `view_audit` or `approve_actions` (`canAccessGovernance`), outside Dev Mode and simple mode's hiding alike. `getGovernanceOverview` returns the config, what the reader may change (`canEdit`, `canPause`…), the workspace's approvals default and every agent the reader may list (`listsAgentTo`: a private agent only for who sees it) with its level and pause, the count of "Aprovar sempre" rules (someone else's own connection left out, as `listApprovalRules`), isolation (separate operation, kept names, isolated channels, channels with a restricted browser), agents with their own brakes, the last 7 days' guardrail counts and the last 20 guardrail and security events of 30 days.
- The events list is built from safe fields: never a tool's input, and nothing of a tool in someone else's own connection (`personalOf`) beyond that it was one.
- Policy changes are audited as `guardrails.policies_updated` with modes and counts only, never a list's terms. The audit gains search by these actions and refusals and an export for administrators.

## Consequences

- One JSON column to read on hot paths, cached per process; a workspace with nothing set pays one cached read.
- The operator's controls and the workspace's own stay apart: support never has to wonder whether a customer lifted a hold.
- Policies are deterministic and auditable; DLP may miss data in shapes its detectors don't know, which custom terms narrow.
