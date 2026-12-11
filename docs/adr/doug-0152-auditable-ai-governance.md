# doug-0152: An audit trail and AI governance an ISO/IEC 42001 auditor can rely on

Status: accepted, 2026-12-08. This instance's own. Extends docs/adr/doug-0136-guardrails-and-governance.md.

## Context

On 2026-11-17 the twin sync of doug-0013 looped: it carried one custom connection ("Epidemic Sound") back and forth
between three workspaces, each copy renamed `freeLabel(…) + " 2"`, until a cleanup removed 1,210 copies in one
transaction. Reading the trail afterwards showed four faults an auditor would raise:

1. The sync's 1,248 `connector.carried` rows and ~26,000 `agent.access_changed` rows name a person as the actor; an
   automatic process did them.
2. The application's database role may `UPDATE` and `DELETE` `audit_log`; nothing would show a row was changed.
3. The screen shows 1,210 lines "Desconectou um app conectado" with an 822-character name and never the system's
   reason.
4. No incident record says what happened, what was touched and what keeps it from happening again.

ISO/IEC 42001 certifies an organization's AI management system: policies, people, risk and review. Software can't hold
those for a workspace, but it can make every piece of evidence exact, tamper-evident and one click away. That is the
goal.

## Decision

Three parts, each its own section of the code. Names below are the contract between them.

### Part 1: a trail nobody can change unseen

- **Append-only in the database.** A trigger on `audit_log` refuses `UPDATE` and `DELETE`, except: the cascade of a
  workspace's deletion (`purgeWorkspace`) and reset, and retention, each only inside a transaction that set
  `SET LOCAL talos.audit_purge = '<reason>'` through one helper, `allowAuditPurge(tx, reason)` in
  `packages/engine/src/audit-chain.ts`. Made at boot by `EXTRA_COLUMNS`.
- **A hash chain per workspace.** New columns `audit_log.seq bigint` (per workspace, from 1), `prev_hash text`,
  `hash text` (hex SHA-256 over a canonical JSON of the row's fields and `prev_hash`). Written by `recordAudit` under a
  per-workspace advisory lock, so the chain has no forks. Rows written before the chain existed are chained once by a
  backfill in id order (`chainBackfill`), recorded as `audit.chain_started`.
- **Daily checkpoints outside the rows.** `audit_checkpoints (org_id, seq, hash, signed_at, signature, key_id)`:
  the chain's head signed with Ed25519 by the server's own key (`instance_secrets`, made once), by the workers'
  `auditCheckpoints` tick. A checkpoint can also be handed to an optional sink adapter (S3 Object Lock or an email to
  the owner) behind an env var; off by default.
- **`verifyAuditChain(db, orgId, {fromSeq?, toSeq?})`** → `{ok, checked, headSeq, headHash, firstBreak?: {seq, why},
  checkpoints: {seq, ok}[]}`. Route `GET …/audit/integrity`; the Atividade tab's "Verificar integridade" button.
- **Who really acted.** `AuditEntry.actor.type` gains `routine`. Any write made by a job, a sync, a routine or a
  worker is `system` (or `routine`, or the `agent`) with `onBehalfOfUserId` set to the person it acted for, never
  `person`. New `audit_log.cause jsonb` `{type: "message"|"approval"|"routine"|"run"|"job"|"sync"|"request", id}`:
  what set the change off. A test walks every `recordAudit` call site reachable from a job handler or worker tick and
  fails when one writes `type: "person"`.
- **Bulk operations are one operation.** `audit_log.operation_id uuid`; `withAuditOperation(tx, {kind, summary},
  fn)` stamps every row written inside it. The reader folds an operation's rows into one line ("Limpeza do sistema:
  removeu 403 cópias duplicadas") that opens to its rows.
- **Corrections are appended.** `annotateAudit(db, {orgId, actor, note, rows: {fromId, toId, filter}})` writes one
  `audit.annotated` row; the reader shows the note on every row it covers. History is never rewritten. A one-off
  boot step writes the annotation for 2026-11-12…17 (`TWIN_LOOP_NOTE`) where those rows exist.
- **Reading the trail is on the trail.** `GET …/audit` pages past the first and every export write `audit.read` /
  `audit.exported` (who, filters, count).
- **The screen.** The actor is always said ("Sistema", "Rotina X", "@agente em nome de Ana"), the reason shows
  under the line, names are cut at 80 characters with the full one in the detail.

### Part 2: the AI system in view (`packages/engine/src/ai-governance/`)

- **AI inventory**, derived, never typed: one card per agent (model, provider, brain, credential source, connectors and
  scopes, data classes it reaches, owner, approvals mode, risk tier, last review, change history from the trail).
  `aiInventory(db, orgId)`, `aiSystemCard(db, orgId, agentId)`.
- **Impact assessment per agent**: `ai_impact_assessments` (agent, answers, risk tier `low|medium|high`, review
  every N days, who, when); asked when an agent is made or its reach grows; overdue ones are a notice to the owner.
- **Access reviews**: `access_reviews` + `access_review_items`: quarterly (configurable), the owner keeps or cuts each
  agent's grants; every decision is an audit row; cut means the grant is removed.
- **Human oversight measured**: share of sensitive actions a person decided, by agent and month; an agent on "Nunca
  perguntar" needs a written reason (`agents.never_ask_reason`), listed as an exception.
- **Data to providers**: which provider received which data class (from usage and tool rows), by month.
- **Incident register**: `ai_incidents` (title, severity, status, cause, fix, prevention, opened/closed by) and
  `ai_incident_audit_links` (rows or an operation). The 2026-11-17 loop is filed as the first by the boot step of part 1.
- Governance tabs "Inventário", "Revisões", "Incidentes"; routes `apps/server/src/routes/app/ai-governance.ts`.

### Part 3: evidence on one click (`packages/engine/src/audit-evidence/`)

- **Control map** in code (`controls.ts`): each ISO/IEC 42001 Annex A control and ISO/IEC 27001 Annex A logging and
  access control the product supports, with the evidence query that proves it and what stays the organization's own
  (policy, people). A draft Statement of Applicability is generated from it, never claiming a control the product
  can't evidence.
- **Evidence pack**: `GET …/audit/evidence-pack?from&to` → a ZIP signed with the checkpoint key: inventory, impact
  assessments, access reviews, oversight figures, provider data flows, incidents, guardrail and approval-rule change
  history, the trail as CSV with its integrity proof, and the control map. Its download is an audit row.
- Governance tab "Auditoria" with the pack, the integrity status and the control map.

## Consequences

- The app's role can no longer edit the trail; a deletion of audit rows exists only through `allowAuditPurge`.
- Each audit write takes a per-workspace advisory lock; measured on the hot path before merging.
- A workspace's trail since the chain started is verifiable by anyone with the server's public key.
