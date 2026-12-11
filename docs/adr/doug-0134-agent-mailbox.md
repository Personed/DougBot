# doug-0134. An agent's own mailbox: an address on the server's domain, each message wakes the agent

- Status: Accepted
- Date: 2026-12-04
- This instance's own. Extends ADR 0038 (mailboxes for agents) and ADR 0053 (routines). Takes the place 0102 (MillionSend inboxes, withdrawn) left: a mailbox that is the agent's, not a person's.
- Code: `deploy/agent-mail/` (the Cloudflare Email Worker, `install.sh`), `packages/adapters/src/agent-mail.ts` (signature, `parseInboundMail`, `inboundAttachment`), `packages/engine/src/mail/agent-mailbox.ts` (the mailbox behind the mail tools, `receiveAgentMail`, `createAgentMailbox`, `removeAgentMailbox`), `agent_mail_messages` and `mail_accounts.agent_id` (`EXTRA_COLUMNS`), `apps/server/src/routes/app/agent-mail.ts`, `POST /api/webhooks/agent-mail` (`routes/webhooks.ts`), `AGENT_MAIL_DOMAIN` and `AGENT_MAIL_SECRET`, web `pages/agent/AgentInbox.tsx`.

## Context

Agents read people's mailboxes (Gmail, Outlook, IMAP). Many jobs want the opposite: an address that is the agent's own (`vendas@…`, `suporte@…`) that clients and services write to, and an agent that learns at once that something arrived. Our other product ran this for months: a Cloudflare Email Worker on a domain of its own, a mailbox per bot, and a hook per message that woke the bot. People asked for the same here, installable by anyone who runs a server.

## Decision

1. **The domain is the server's.** `AGENT_MAIL_DOMAIN` and `AGENT_MAIL_SECRET` turn it on (`MailAdapters.agentMail`). Without both, nothing in the apps says it.
2. **Mail arrives through a Cloudflare Email Worker.** Email Routing's catch-all hands every message to `deploy/agent-mail/src/worker.js`, which sends it untouched to `POST /api/webhooks/agent-mail` with the envelope recipient, a delivery id and an HMAC-SHA256 over the time, the delivery, the recipient and the body's hash (`signAgentMail`; 5 minutes either way). The server answers 404 for an address nobody has and the Worker bounces it; on any failure the Worker keeps the message in R2 and tries again every five minutes for three days. Running our own SMTP server was not chosen: Cloudflare takes the spam, TLS and reputation work, and the Worker is a few dozen lines anyone can read. `install.sh` publishes the Worker, makes the bucket, sets the secret, turns Email Routing on (a subdomain gets its own records) and points the catch-all at the Worker, refusing to take over a catch-all that goes elsewhere without `--force`.
3. **The mailbox is a mailbox.** A `mail_accounts` row with `via = agentmail`, `agent_id` and the address, one per agent and one address per server (partial unique indexes). Messages are rows in `agent_mail_messages` (the text read once, HTML as text, as IMAP does), the raw source in the platform's blob store for attachments. A `MailConnector` reads them, so the agent uses the same `mail_<slug>_*` tools, rules, approvals and untrusted wrapping as any mailbox (ADR 0038). The people's mailbox lists leave these out: they live on the agent's page, as the fact sheet's "E-mail" row right under its "Computador" (`MailNow`): the address and what is unread, opening the mailbox (or the address to create) in a dialog.
4. **Each message wakes the agent.** Creating the mailbox makes a routine watching its inbox (`trigger: email`, report in the creator's DM, the name and instructions in the creator's words). `receiveAgentMail` keeps the message once per delivery and hands it to every active routine watching the mailbox through `ingestMail`, so a burst joins one run and a failed run gives its messages to the next. The news carries the message itself, as the original's hook did: its sender, subject, text (up to 1,500 characters, `SNIPPET_KEPT`) and its attachments' names, inside the outside-content envelope; the agent opens the whole message and its files with the mail tools. A person can pause, edit or delete that routine in Rotinas; the card offers to make it again.
5. **Replies go out as the address.** Through the server's email sender (`EmailMessage.from`, `headers`, `cc`, `bcc`, `attachments`, added for this), in the thread (`In-Reply-To`, `References`), a copy kept in Sent. The provider must be allowed to send as the domain. A server whose sender doesn't deliver says so on the card, and the tool tells the agent nothing went out. Sends ask a person as in any mailbox.
6. **Who.** Who manages the agent creates, reads and removes its mailbox (`requireAgentManager`). Removing deletes its routines, its access and its messages and frees the address.

## Consequences

- One Worker serves one server: another server needs its own domain or subdomain.
- A message the server refused as too large (above 40 MiB) is bounced; Email Routing's own limit is lower.
- A workspace reset erases the messages (`RESET_ERASES`); their raw sources stay in the blob store, as other platform blobs do after a purge.
- Outbound deliverability is the email provider's: SPF and DKIM for the domain are set there, not by `install.sh`.

## Addendum 2026-12-06: the workspace in every address

On a server shared by many accounts, several workspaces have an agent called Rosa. With one address per server and first come, first served, the first workspace kept `rosa@` for good and the next got `rosa-1a2b@`, a mark nobody reads. Now every address is the agent's part and the workspace's: `rosa.acme@mail.talos.app`.

- **The workspace's part** (`organization_settings.agent_mail_name`, unique on the server, `EXTRA_COLUMNS`) is chosen from the workspace's name at its first mailbox (letters and digits, accents dropped, up to 24: "Zim Content" → `zimcontent`; `acme2` when another workspace has `acme`; `w` and the id's first characters for a name with no Latin letters) and kept: renaming the workspace doesn't move its addresses. `workspaceMailName` in `agent-mailbox.ts`; the view's `workspacePart`.
- **The agent's part** is what a person types (`agentMailAgentPart`: letters, digits, hyphens, underscores, up to 32, no dot), so the part after the last dot is always the workspace's and no workspace can take a name inside another's. Unique within the workspace; the suggestion is the agent's handle, numbered when the workspace already has it.
- Reserved names (`postmaster`, `abuse`) are no longer a concern: no address is a bare word.
- Mailboxes made before keep their address. The mail tools' names follow the whole local part (`mail_rosaacme_read`), as for any mailbox.
- The conversation's right pane shows the mailbox as its own tab, "E-mail", beside Agora, Tela and Arquivos (`AgentMailPane` in `AgentInbox.tsx`, `RunPane.tsx`), for who manages the agent.
