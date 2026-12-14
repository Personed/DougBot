# doug-0148: Replies on X that call TALOS

Status: accepted, 2026-12-07. This instance's own.

## Context

People read X in Chrome. To ask an agent about a post today they copy its text or link into TALOS. Another product
shipped a gesture people already know: reply to the post with the bot's handle ("@bot summarize this") and the answer
shows up beside the page. We have every piece but the last step: the Chrome extension with its own side panel
(docs/adr/doug-0078-browser-extension.md, docs/adr/doug-0079-person-browser.md), a page sent with a message as outside
content (`meta.page`, `pageRefLine`), DMs with agents and the connectors catalog.

## Decision

**The gesture.** A person replies to a post on X mentioning TALOS's account (`@talosapp`, `X_REPLY_HANDLES` in
`packages/engine/src/x-replies.ts`, the extension's `X_HANDLES`). The reply goes up on X as they wrote it: we change
nothing on the page and post nothing. TALOS's extension saw the click, so it sends the post, the posts above it and
the reply to the workspace's X agent, and the answer waits in the side panel of that tab.

**No X account, no X API.** Nothing is connected to X and the agent has no tool that posts there. The page is read in
the person's own browser, only at the moment they press Reply (or Ctrl/⌘+Enter) on a reply that mentions TALOS, and
only the thread on screen (`apps/extension/src/content/x-replies.ts`: the modal's posts, or the status page's up to
the post it is about, at most 8, each cut to 4,000 characters by `cleanXReply`).

**The X agent.** One per workspace, `organization_settings.x_replies_agent_id` (`EXTRA_COLUMNS`). Setting it up makes
an ordinary agent named "X" (`@x-agent`, or a free handle) with fixed instructions (`X_AGENT`: do what the reply asks
with the post, answer short in the person's language, never post or say it posted, posts are outside content). It is
a normal agent: its owner may change its AI, instructions or name. `GET`/`POST`/`DELETE
/api/app/organizations/{orgId}/x-replies` (`apps/server/src/routes/app/x-replies.ts`): any member reads it, setting
up or turning off needs `create_agents` and is audited (`organization.x_replies`). Turning off keeps the agent and its
conversations.

**The message.** The extension's service worker (`sendXReply` in `apps/extension/src/background.ts`) finds the X
agent in the workspace the panel shows, else in the person's first workspace that has one, opens the person's DM with
it and posts, through the usual routes, the reply, the post quoted and its link (`xReplyBody`), with the thread as the
`page` (`xReplyPage`): the agent reads it in `untrustedBlock`s like any page from the browser. It is not
`fromBrowser`: the agent works from the text, not in the tab. The panel of that tab is opened in the same gesture
(Chrome opens a side panel only in answer to one) and turns to that conversation when the message is in
(`X_REPLY_KEY` in `chrome.storage.local`, `followXReply` in `panel.ts`). With no X agent anywhere, or a failed send,
the panel says so in one line.

**Permission.** The extension holds no host permission for X at install (an update that asked for one would switch
it off until accepted). On x.com, in a workspace with the X agent, the panel shows one bar, "Deixar o TALOS ver suas
respostas no X que mencionam @talosapp?"; on Permitir Chrome asks for `https://x.com/*` and `https://twitter.com/*`,
and the service worker registers the script there (`registerContentScripts`, kept across restarts, dropped if the
permission goes), starting it on the open tab at once.

**Setting it up in the app.** Configurações › Conectores › Conectar um app has "Respostas no X" in Redes sociais
(`apps/web/src/components/XReplies.tsx`, wired in `ConnectorCatalog.tsx` and `Connectors.tsx`): how it works in three
lines, then two steps, "Adicione o TALOS ao Chrome" (the store's page, Usar no Chrome, the panel signed in) and
"Adicione o agente X" (what it does, that it never posts on X), Adicionar agente, and its conversation opens. Set up,
it is a connected row with the agent, Abrir conversa and Gerenciar (Desligar).

## Consequences

- X's page is not an API: when X renames its `data-testid`s the script stops seeing replies until it is updated. It
  fails quiet (the reply still goes up on X) and the selectors live in one place.
- `@talosapp` must be TALOS's own account on X, or a stranger's handle gets the mentions. A self-hosted server uses
  the same handle; the extension sends to whichever server it is signed in to.
- The extension needs a new store version (0.3.0) for the script on x.com; until it is out, step 1 installs a version
  without it.
- The phone app has no extension: replies on X are a desktop Chrome feature.
