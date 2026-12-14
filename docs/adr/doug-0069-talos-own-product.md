# doug-0069: TALOS presents itself as its own product

Status: accepted (2026-11-26) · This instance's own · Builds on SYNC-DOUG.md ("Marca": `brandText`/`brandTree`),
docs/adr/doug-0032-client-code.md (a client's name) and docs/adr/doug-0044-talos-official-repo.md (the repositories)

## Context

TALOS started as a copy of agentes.chat that follows it every day. The apps already rename the original project's
name where text leaves for a person (`packages/i18n/src/brand.ts`), so the screens say TALOS. But the product still
introduced itself as a copy in places a person reads: the repository's page ended on "TALOS is a fork of
agentes.chat", and text written for the agents, which they repeat to people (a refusal, a status), called the
computer app "the agentes app", and the agents signed their commits "Theo (agentes)".

The owner's direction: TALOS is its own product now. People who use it, install it or read its repository should
meet TALOS, and only TALOS, except where the license requires naming where the work comes from.

## Decision

**TALOS names itself, everywhere a person or an agent reads.** No text that reaches a person, and no text an agent
reads and may repeat, calls TALOS a fork, a copy or a version of another product, or names the original project as
the product.

**Attribution stays exactly where the license puts it, and nowhere else:**

- `LICENSE`, `NOTICE` (with its section 7(b) attribution line), `TRADEMARKS.md`, `CLA.md` and `COMMERCIAL.md`;
- copyright headers in files;
- the Appropriate Legal Notices: "Based on agentes.chat by Codari Global, LLC" in Settings › About on the web
  (`settings.about.basedOn`, a `KEPT_KEYS` entry), the phone's About and the desktop's About menu (`menus.rs`), and the
  help page `open-source` (`apps/web/src/docs/doug-docs.ts`);
- the AGPL-3.0 section 13 source offer (`SOURCE_URL`) and the terms.

None of these change, and none of them goes through `brandText` (or goes through and stays as written).

**The repository's page** (`.github/README.md`, `.github/README.pt-BR.md`) presents TALOS and ends on a short
credits line ("Credits: based on agentes.chat by Codari Global, LLC · AGPL-3.0") instead of "a fork of".

**Text for the agents** says "the TALOS app" for the app on a computer (`BRAND_NAME`), and agents sign their commits
"Theo (TALOS)". The runner's binary (`agentes-runner`), its folders, the MCP server's id, the package scope's old
names, storage kinds and every other identifier keep their names: they are code, not words, and renaming them would
break computers, connections and data already out there.

**The rename layer stays.** The daily merge from the project TALOS is based on still brings text that names it;
`brandText`/`brandTree` keep renaming it where it leaves, and `packages/i18n/test/brand.test.ts`,
`packages/engine/test/email-brand.test.ts` and `apps/server/test/brand.test.ts` keep failing on any string that still
would. TALOS's own new text is written with TALOS's name from the start and never says "fork".

**What stays as written, on purpose:** addresses (`agentes.chat` hosts, `ping@agentes.chat`, registry images),
`instance.name` (`"agentes.chat"`, which the apps check in `GET /api/instance`), user agents, encryption labels
(`crypto.ts`, `secret-box.ts`), and documents for the people who maintain the code (`SYNC-DOUG.md`, the workflows,
code comments), where "fork" is the accurate engineering word for how the repositories relate.

## Consequences

- A person meets one product, TALOS, in the apps, the emails, the help, the agents' words and the repository's page;
  the license's attribution is where the license asks for it, unchanged.
- A new string that says "fork" or names the original project as the product is a bug, caught by the brand tests
  where it is the original's name and by review where it is "fork".
- Commits agents make from now on read "Name (TALOS)"; older commits keep their author.
