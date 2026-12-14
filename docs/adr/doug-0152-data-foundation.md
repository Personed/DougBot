# doug-0152: Data Foundation: a data catalog the gateway enforces, and the 15 protocols in Governança

- Status: accepted
- Date: 2026-12-08
- Builds on: doug-0136 (guardrails and governance), ADR 0039 (databases), ADR 0099 (personal connections), doug-0133 (team incidents)

## Context

Organizations that adopt agents under a data governance program (ISO/IEC 42001 management systems, LGPD programs)
describe their data architecture with a transversal layer often called the Data Foundation: rules for security,
governance, quality, transparency and traceability applied at every stage. A common list has 15 protocols:

1. Data catalog
2. MDM / data dictionary
3. Data classification
4. LGPD
5. Access profiles (RBAC)
6. Masking
7. Lineage / traceability
8. Audit trail
9. Data quality
10. Data versioning
11. Data retention
12. Access approval
13. Observability
14. Cybersecurity
15. Agent and model governance

Most of these were already in place: roles and agent scopes, the audit log and its export, DLP, approvals, team
incidents, encrypted credentials, contained computers, prompt-injection detection, guardrails and the kill switch.

Three things were missing:

- A catalog. Nothing recorded what a source is, who answers for it, what its terms mean or how sensitive it is.
- A classification that changes what agents get.
- A single place that shows each protocol and whether it runs in this workspace.

## Decision

### The data catalog

There is one catalog per workspace, in `organization_settings.data_catalog` (`EXTRA_COLUMNS`), read through
`normalizeDataCatalog` and `getDataCatalog` (`packages/engine/src/data-catalog.ts`, cached per process).

There is one entry per source agents read:

- a shared connection (`connector_connections`, never a person's own: ADR 0099);
- or a database (`db_connections`).

Each entry holds:

| Field | What it holds |
| --- | --- |
| `domain` | The source's domain. |
| `ownerUserId` | The responsible person, who must be a member. |
| `classification` | `publica`, `interna`, `confidencial` or `sensivel`. |
| `description` | What the source holds. |
| `dictionary` | Terms with their meanings. |
| `retentionDays` | How long the source keeps its data. |

Writes go through `setDataCatalogEntry`, which needs `configure` and audits as `data_catalog.updated`. The audit
keeps the names of the changed fields, the classification before and after, and the number of dictionary terms.

### What the classification does (the Tool Gateway, on every brain)

A database's tools and a connection's tools both carry their source's id as `connectionId`, so the gateway finds the
entry with `catalogEntryOf`.

| Classification | Effect |
| --- | --- |
| `confidencial` | The answer is masked before any model reads it (`maskedByCatalog` inside `run`, also used for approved calls). The masking is CPF, CNPJ, cards, e-mail, Brazilian phones, PIX keys and the workspace's own DLP terms, whatever the DLP mode says about outbound data. A masked answer writes `data_catalog.masked` with its detectors and counts, never the data. |
| `sensivel` | Masked as above, and every call waits for a person: the same forced approval as DLP's `approve` and the mandatory approvals. "Aprovar sempre" and "Nunca perguntar" don't lift it. |
| Any cataloged source | Its `tool.call` rows carry `details.data` (kind, source id, domain, classification). This is the lineage: run, person, tool and source together in the audit log and its export. |
| Any cataloged source | Its listed tools add the entry's domain, classification, description and dictionary to their description (`catalogToolNote` in `grantedFor`). Agents read the business's own terms where they use the source. |

### The 15 protocols, said by the workspace

`getDataFoundation` (`packages/engine/src/data-foundation.ts`) reads each protocol against the workspace: the catalog,
the guardrails and counts over 30 days. It returns numbers and words only. Each protocol gets a status:

- `active`: the control runs on every call, or the catalog is complete for it.
- `partial`: some of it runs, or part of the catalog is filled.
- `gap`: nothing is set up yet.

The rules are the pure `dataFoundationItems`, which is what the tests hold. The routes are:

- `GET …/governance/data-foundation`
- `GET …/governance/data-catalog`
- `PUT …/governance/data-catalog/{kind}/{sourceId}`

The web shows them as Governança › Data Foundation (`DataFoundationTab.tsx`). The phone keeps the existing tabs for
now; the client hooks (`useDataFoundation`, `useDataCatalog`, `useSetDataCatalogEntry`) are shared.

### What stays partial, and why

- **Quality (9):** every delivery is checked against its goal and its proof (doug-0040, doug-0042). The quality of a
  source's own records (duplicates, conflicting values between systems) is measured where the records live. TALOS
  reads governed copies; it doesn't own them.
- **Versioning (10):** skills (`skill_revisions`), live documents and Drive files keep versions. A source's records are
  versioned at the source.
- **Retention (11):** the catalog records each source's retention. TALOS never keeps a copy of the source's data
  beyond the run's own transcript, so there is nothing here to purge on the source's schedule.

## Consequences

- An administrator can catalog a source in one form and immediately change what agents see from it.
- Classifying a source `sensivel` makes every agent stop and ask on each access. A workspace that wants routine
  reads of that source has to classify it `confidencial` (masked, no approval).
- The masking reads answers as text. A source that returns personal data in a format the detectors don't recognize
  isn't masked. The workspace's own DLP terms cover names and identifiers it knows of.
- No migration: the column comes from `EXTRA_COLUMNS`, and `{}` means nothing is cataloged. A workspace reset keeps the
  catalog, since it keeps the connections.
