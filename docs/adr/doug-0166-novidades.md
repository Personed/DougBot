# doug-0166: Novidades, a changelog for people under "…"

Status: accepted (2026-12-09). This instance's own.

## Context

Every deploy of TALOS's own server posted a message in the workspace's #general with the commits it brought
("fix(opencode-go): …"). It was posted through the owner's session, so it read as the owner writing to their own team,
and it listed commit subjects that say nothing to the people who use the app.

## Decision

1. **No deploy writes into a conversation.** What changed is not a message from anyone.
2. **Novidades lives under the rail's "…"**, beside Ajuda: a side panel that slides in from the right (`SidePanel`), its rows coming in one after another, a quiet list grouped by day, each change one row: its icon
   and title on one line with its kind (Novo, Melhorou, Corrigido) at the end, one short sentence, and where it helps
   what the person would say to use it, plus "Abrir" when it has a page. Short by rule: a body of at most 90
   characters, a title of at most 48.
3. **Written by hand**, in Portuguese and English, in `CHANGELOG` (`packages/client/src/lib/changelog.ts`), newest
   first, when a change reaches people. Never a commit subject, a pull request's number or a hash
   (`packages/client/test/changelog.test.ts` holds it).
4. **Unseen is a dot on "…"** and a count on the item until the dialog is opened, remembered per browser (the last entry
   seen); a lost memory only shows the dot again.

## Consequences

- The deploy script stays quiet in the chat. Its log keeps the commits.
- A change worth telling people about gets an entry in the same pull request.
