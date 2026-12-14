# doug-0079: Agents in the person's own browser

Status: accepted, 2026-11-27. This instance's own. Phase 2 of the browser extension (doug-0078).

## Context

An agent's browser today is its own: Chrome on its connected computer (ADR 0040), or the server's headless one for the
Doug (doug-0062). Neither is signed in to the person's accounts. So an agent asks the person to sign in for it, or
waits for a password in the Vault, for exactly the sites people use most: their e-mail, an ad account, a supplier's
portal, the form in front of them.

The extension (doug-0078) already puts the conversation in Chrome's side panel, beside the page. The next step is
the agent doing the work in that window: the agents in the panel, and the agent acting in the tab beside, on one
screen.

## Decision

**The person's tab is one more screen of the screen layer (ADR 0054).** Two tools, `person_browser_read` and
`person_browser_do` (`packages/engine/src/person-browser/tools.ts`), under `browser:use`. `person_browser_do` takes the
same plans as `browser_do` (targets in words or numbers, `expect`, `wait`, `read`), run by `runPlan` on
`personTabSurface` (`surface.ts`). Each action, its settling and the look after it are one round trip, as a desktop's
`desktop.act` is. Passwords are never typed there (the person signs in), nothing is dragged, and a dialog in the way is
never closed on a guess (`dismiss: false`): in the person's own browser it may be theirs.

**Only for the person behind the run, only while their panel is open.** The tools are offered in a run a person is
behind (`personBehindCall`), and only while that person's panel is linked to the workspace (`tabLinkOf`). The tools
are in hand from the first turn then (`CORE_TOOLS` in `tools/directory.ts`). Routines and unattended runs never get
them.

**The person says yes in the panel, and Parar ends it.** The first call asks in the panel's own bar: "Ana quer usar
suas abas nesta janela. Você vê cada passo e pode parar quando quiser", with Permitir and Agora não. On Permitir,
Chrome is asked for `debugger` (an optional permission, asked on that click). The yes holds for that panel's opening.
Then:

- each agent works in a tab of its own, in a tab group named "TALOS · Ana";
- Chrome's own "TALOS started debugging this browser" bar shows over the page;
- the panel's bar says "Ana está usando suas abas" with **Parar**.

Parar, or Cancel on Chrome's bar, lets every tab go at once, and every later call is refused as `stopped`, which the
agent reads as "the person stopped you". When the panel closes, the service worker lets the tabs go
(`background.ts`), so no agent keeps a tab with nobody watching. A first `open` makes the agent's tab beside the
person's. Without one, the agent acts on the tab in front of them, which is what "preenche esse formulário" means.

**Two modes, the person's choice in the panel: "Aprovar envios" (the default) and "Automático".** The bar holds a
button that switches them, kept in the extension and sent with the panel's link, so the agent's tool says which one it
works under.

- In "Aprovar envios", the panel stops at the step that can't be undone and asks, in the exact step and with the
  control's own words: "Ana quer clicar em “Enviar mensagem”. Isso não se desfaz.", with Aprovar and Não. That step is
  a click on a form's submit, or on a control whose words say send, pay, buy, delete, publish and the like, or Enter
  that sends a form (`finalOf` in `page-scripts.ts`, `finalStep` in `tab-driver.ts`).
- A no, or no answer in 170 seconds, leaves the step undone. The agent reads that the person said no, not to try it
  again and to ask them in the chat.
- "Automático" does every step; Parar stays.

The question is the panel's, not a card in the chat: the person is looking at the page, the step is known only once
its target is found on it, and nothing the agent sends can answer it.

**How a call travels.** The server and the panel have no channel of their own. The app in the panel's frame has the
realtime socket and the session, so it carries the calls:

1. The app keeps the panel's link (`PUT …/tab-link`, every 30 seconds, gone 90 seconds after the last beat): the
   panel's id for this opening, and whether the person said yes.
2. An agent's call is stored as a short-lived row and announced to that person as the user event `tab.call`. It
   carries the call itself when it fits the pub/sub's payload; otherwise the app reads it with `GET …/tab-calls/{id}`.
3. The app hands the call to the panel (`tab-call`). The panel acts and answers (`tab-reply`), and the app posts the
   answer (`POST …/tab-calls/{id}`).
4. The answer wakes the waiting call on whichever server it runs (`tabReplyTopic`, ids only on the pub/sub).

Links and calls live in Better Auth's `verifications` table, as the realtime tickets do (doug-0078), so there is
nothing to migrate and they expire on their own. A call is the person's own: their user id is in the row and checked
against the session on every read and answer. With two panels open, only the newest one is linked.

**The panel acts with Chrome's debugger** (`apps/extension/src/tab-driver.ts`):

- real mouse and keyboard input (`Input.dispatchMouseEvent`, `Input.insertText`, `Input.dispatchKeyEvent`);
- the page read in an isolated world of its own (`Page.createIsolatedWorld`), so the page's scripts never see the
  refs or the reader;
- a JPEG of the tab for the judge's eyes (`Page.captureScreenshot`).

The reader (`page-scripts.ts`) writes the page in the screen layer's form (`- button "Enviar" [ref=e9]`, a field with
its value after a colon, a password's value never), so targets in words, checks and reports work as on the agent's own
browser. Calls are done one at a time.

**The page is outside data.** What the panel reads reaches the model only inside `wrapPage`'s untrusted block, as the
agent's own browser does. The tools' description holds the agent to the person's clear yes in the conversation before
it pays, sends something to other people, deletes or publishes there.

## Consequences

- Checked end to end in Chromium (headed, under Xvfb) with a fictitious store. Asked in the chat to fill in its
  contact form and send it, the agent asked in the panel, filled in every field (a list and a box included), sent it
  and answered with the protocol number the page showed. Parar let the tab go at once, and the next call asked again.
- `debugger` is optional, so the first version in the store can go without this phase. Chrome warns about it when it
  is asked for ("read and change all your data on all websites"), and its review is stricter. The listing and the
  privacy policy say what it is for.
- Checked end to end again in "Aprovar envios": the agent filled in the form, the panel stopped at "Enviar mensagem",
  and the form was sent only after Aprovar.
- Not yet: the agent's cursor drawn on the page; frames inside the page (`iframe`); file uploads. A purchase made in
  the person's browser is not covered by the instinct mode's purchase rule (doug-0066) yet. In "Automático" the
  final steps rest on the tool's description alone.

## Addendum (2026-12-07): one tab, a panel of its own, and the agent told whose browser to use

People opened the panel on a tab, moved to another, and the agent kept acting on the first one, or used its own
browser on the server and said it had no computer. Four causes, four changes.

**The panel belongs to the tab it was opened on.** The toolbar button no longer opens one panel per window
(`setPanelBehavior` off): `action.onClicked` enables the panel for that tab only (`sidePanel.setOptions` with
`panel.html?tab=<id>`) and opens it there, keeping the click's user gesture. Moving to another tab hides it; coming
back shows it again. The tab driver acts only on that tab (`tabFor` in `apps/extension/src/agents.ts`, error
`no_tab` when it closed); an `open` step navigates it instead of opening a tab of its own.

**The panel is its own small screen, not the app in a frame.** The web app in an iframe weighed several megabytes
and reconnected with it at every deploy. The panel (`panel.ts`, `api.ts`, `live.ts`, `markdown.ts`, about 70 KB)
talks to the app API with the person's cookie from the extension's origin, which `allowedOrigins`
(`apps/server/src/routes/app/context.ts`) accepts for the ids in `BROWSER_EXTENSION_IDS`, and opens `/api/ws` with a
one-use ticket. It shows one conversation with the chosen agent (the right hand first), streams the reply as it is
written, says what the agent does in one line, stops the run with Parar, and keeps the spot marking of doug-0087:
marked spots go with the next message as `page.annotations`. The socket pings and reopens quietly; "Reconectando…"
shows only while it is down, and what happened meanwhile is read again. The tab link (`tab-link`, above) is
renewed every 25 s and at once when its tab becomes active again.

**A message from the panel says where to work.** The panel posts with `fromBrowser: true`; `postPersonMessage`
stores it as `meta.fromBrowser` (app messages only), and the agent reads `FROM_BROWSER_NOTE` after it
(`fromBrowserLine` in `packages/engine/src/page-ref.ts`, through `attachedLine`): web work this turn goes through
`person_browser_do`/`person_browser_read` in that tab, never the agent's own browser or `web_task`, and if those tools
are missing the panel just closed. The tools' own description says the same.

**The panel shows the work, not only the answer.** The agent's face and name head its replies; "Nesta aba" names the
page the agent works on and follows the tab; a first look offers the usual browser work in one tap (summarize the
page, fill its form, pull its data into a table, mark spots and ask); and while a run works, its steps show as a card
in the conversation, in the person's words (`STEP_TOOLS` and the `step_*` strings: a tool with no words of its own
shows no line, never its name), folded into "Feito · N passos" when it ends.

**The agent hands the tab over for what only the person can do.** `person_browser_hand_over {message}` (a sign-in, a
code that came by text, a captcha, a payment in their bank's app) brings the tab to the front and shows the message
with Continuar and "Agora não dá", in the panel and on the page (the same card as Aprovar); the call is the `handoff`
op of `TabCall` and waits up to `TAB_ACT_MS` for `done`. The agent never types a password: it hands over and goes on
when they tap Continuar, reading the page again first. `WHOSE` tells the agent so.

**CLI sessions list them up front.** `person_browser_read`, `person_browser_do` and `person_browser_hand_over` joined `DIRECT_TOOLS`
(`cli-session/tool-catalog.ts`): behind `tool_search`, an agent on Claude Code or Codex found its own browser tools
first and never looked.

Checked end to end in Chromium with the built panel and a local server (DeepSeek Flash as the right hand's model):
asked to fill a supplier form and send it, it asked to use the tab (2.8 s), filled every field, stopped at the send
button for Aprovar and sent it (form received at 8.9 s), in the same tab; asked to open a site while on another page,
it navigated that tab with no new one; a marked spot was read back by the agent; Parar canceled the run; a server
restart showed "Reconectando…" for about 3 s and the next reply arrived live; at a store's sign-in it handed the tab
over, and after the person signed in and tapped Continuar it read the open order. Recorded again on real sites
(a public order form, Wikipedia, GitHub's sign-in).

## Addendum 2026-12-08: the permissions come with the install

The panel's Allow did nothing in a Chrome installed from the store: it asked Chrome for `debugger` as an optional
permission, and Chrome refuses that one (`permissions.request` fails with "Only permissions specified in the manifest
may be requested"). The checks above had granted it up front, so they never took that path.

- `debugger` and every site (`host_permissions: ["<all_urls>"]`) are install-time permissions. Chrome names both in its
  install prompt (an update that adds them waits for the person's yes in Chrome). Allow is the person's yes inside the
  extension and asks Chrome for nothing. `apps/extension/test/manifest.test.ts` holds the manifest to it.
- The setup page's "Abrir painel lateral" knows its tab before the click: a tabs query awaited first lost the click,
  and Chrome opened no panel.
- When the panel's tab is a Chrome or extension page (the setup page, a new tab), an agent's first `open` navigates it
  with the tabs API, where Chrome lets no debugger in, and the work goes on from the site.

Checked in a real side panel with nothing granted by hand: the setup page's button opened the panel, a request sent
from that tab asked to use it, Allow turned into "Doug está usando suas abas", the agent opened Wikipedia in that same
tab and answered, Marcar started on the site, and the toolbar icon opened the panel on a site and on the setup page.

## Addendum 2026-12-08: the panel's look

The panel reads as the product, not a form: drawn icons (`apps/extension/src/icons.ts`) in place of type glyphs, the
agent's photo or the Doug's own mark as its face, the page and the agent's work as cards under the head, a first look
with the usual work as four tiles, the run's steps on a line, and the composer as a card over the conversation's foot.
Only the identity's tokens (`talos-tokens.css`) and the fonts already packed; the kit's heights and radii hold.

## Addendum 2026-12-09: TALOS's glass, laid out as a chat app

The owner found the panel of the addendum above did not read as TALOS. It now takes the app's own glass, the values
of `vidro.css` (docs/adr/doug-0055-redesign-vidro.md) in the person's theme, dark or light, with its grain, and a chat app's
layout: the agent as the app's conversation head (its face with the presence dot, its name, the AI it thinks with
under the name, no pills), a first look with one question and the usual work as chips, the person's
words in the app's graphite bubble and the agent's answer at the column's width, what the agent does and asks as a
glass card over the composer. No line for the page: the panel belongs to its tab, so the page is the one beside it. Beside the agent's name, its AI, as the app's picker: Automático or a model the workspace can use (`GET …/models`), saved on the agent (`PATCH …/agents/{id}`) with a key of the model's provider; shown only for an agent on an API model this person may change, a computer's brain being changed in the app. Corners stay small (12 on 40, 10 on 32, the composer 16). A microphone beside send records a voice message as the app does
(ADR 0100: `POST …/channels/{id}/voice`, shown only when `GET …/voice/allowed` says so), its words written by the
server. Chrome shows no microphone prompt in a side panel, so the first take opens `mic.html`, a page of the
extension's own, where Chrome asks once; the grant holds for the panel, and the page closes itself.

## Addendum 2026-12-09: Automático by default, the tabs in a "Doug" group

- "Automático" is the default mode. In it the panel lets an agent in without the Allow button: the person opened the
  panel to have the work done. After the person's Parar, the next agent asks again with Allow. A new message or voice
  take from the person in the panel lets agents back in without asking (`stoppedByPerson`, `personAsked` in
  `agents.ts`). "Aprovar envios" stays one click away, and works as before.
- A tab of the person's that an agent uses goes into a green tab group called "Doug" on the tab strip
  (`groupLentTab` in `background/grouping.ts`). It leaves the group when the agent lets it go: Parar, or the panel
  closing (`ungroupLentTabs`). A tab already in one of the person's own groups stays where they put it.
- The notch on the page shows the official logo, drawn by the app icons' drawer (`DOUG_LOGO_SVG`), never a copy
  made by hand.
- The panel's head has "Nova sessão" and "Sessões anteriores", the app's sessions (docs/adr/doug-0056-conversation-sessions.md)
  through the same routes: the panel shows only the current session (`inCurrentSession`), and draws the conversation
  again on `conversation.session`, whether the change came from the panel or from the app.
- The head is smaller (52 tall, a 32 face, glyph buttons of 32 with no plate). The agent's name opens a menu of our
  own, not the system's select: the workspace on top, each agent with its face and @handle, a search past seven, the
  other workspaces at the end. The AI under the name opens the app's picker in the same glass menu, whenever
  `GET …/agents/{id}/brain` says `canEdit` (the Doug's for an admin too): the computer's brains with their models and
  the effort of a fixed one (`PUT …/brain`), and the workspace's API models by maker with their marks (`PATCH` the
  agent), Automático first in each.
- The head holds the AI as a pill: the maker's mark, the model without the maker's word ("Astra 6.2", "Opus 5.5") and,
  quieter, its effort or "Auto"; on Automático, the model it starts from. A narrow panel drops the chevron, then the
  second word. The name's second line is the workspace. "···" holds Abrir no TALOS, the extension's settings, Idioma
  (the browser's, or one of the extension's `_locales`, read by `lang.ts` before a page draws, since Chrome has no
  per-extension language) and Modo claro (`uiTheme`, else the system's). While it connects, the panel shows the Doug
  floating and where it is connecting to.
- The agent's cursor on the page: before each click, fill or hover, the panel tells the page where the agent points
  (`onPoint` in `tab-driver.ts`, `mode: "cursor"` in `page-status.ts`), and a Doug-green arrow with what it is doing
  glides there, click-through, in its own closed top-layer host.
- The fast navigator with Jev is the default way in: `person_browser_task {task, url?, contact?}` does a whole task in
  the person's tab in one call. `web_task`'s navigator loop plans each round on OpenRouter's `NAVIGATOR_MODELS`
  (doug-0062), Jev finds and checks each target, and the steps run on `personTabSurface` with `dismiss: false`
  (`Navigator`/`NavigatorPlace` in `web-task.ts`). It is offered first while the navigator answers for the workspace
  (`navigatorReady`: its own OpenRouter key, else its Doug Wallet, doug-0135 §8.5), and the panel's mode applies to
  its steps as to `person_browser_do`'s. The person never sees a model's name: the panel says "Navegando no modo
  Automático".

## Addendum 2026-12-09: who drives the tab, and QA mode

- **Who drives.** The panel's AI menu puts "Doug Automático" first: the navigator with Jev drives the tab (`person_browser_task`). Picking a model there sets the agent's AI and lets it drive with its own steps. The panel sends the choice on its link (`driver`: `doug`, the default and absent, or `agent`), and `person_browser_task` is offered only on `doug`.
- **QA mode.** A QA button in the panel's composer asks "what do you want me to test?" and sends the next message with `qa` (stored as `meta.qa`, only with `fromBrowser`). The agent reads `QA_MODE_NOTE` under it (`packages/engine/src/qa-mode.ts`) and works as a QA agent for that turn, with the method of open AI testing agents (Playwright's planner, generator and healer; TestZeus Hercules' charters, oracles, reproduction gate and findings ledger; Skyvern's separate validator; Momentic's qa-bench): a test plan first, charters and levers, its own check after every step, a finding only when it shows 2 times in 3, and public testing practice (exploratory tours and SFDIPOT, quick attacks, the Big List of Naughty Strings, W3C's Easy Checks); safety rules (never pay, send, delete, attack, or create real records without the person's word), one proven finding per root cause with a severity, a report written as a document (Drive, PDF download), and the offer to hand it to whoever fixes it as tasks. The button turns itself off once the request is sent, so the answer to that offer is a plain message.
- **Behind the page.** `person_browser_devtools` reads the person's tab DevTools since the agent began to work in it: console errors and warnings, uncaught exceptions, and the page's requests (method, address, status, time, size, failure), with `bodies` what the newest API calls sent and answered (JSON and text, cut to 2,000 characters, values of passwords, tokens, cookies, cards and tax ids masked in the panel before they leave it: `apps/extension/src/devtools-log.ts`). The panel listens on the debugger it already holds for the tab (`Runtime`, `Log`, `Network`), never before an agent works there; the server caps the reply (`tabReplyOf`) and the agent reads it as outside data. QA mode tells the agent to read it after each action that saves, loads or pays, so a test covers the server's answers and not only the screen.

## Addendum 2026-12-11: work asked in the panel goes on to its end

A message typed in the panel (`meta.fromBrowser`) is watched beside the page, often while the agent works in the
person's own tab (a QA pass). Its run never becomes long work (ADR 0121): `workEligible` in
`packages/engine/src/works.ts` says no, so `work_in_background` is not offered and the safety net leaves it in the
conversation. The agent goes on to its end and answers there, as a person watching expects, instead of "Isso vai levar
um tempo, então sigo em segundo plano".

## Addendum 2026-12-11: sessions side by side, one per tab, each with its colour

A person doing QA with agents opened the panel on several tabs to keep two or three agents testing at once, and could
not tell which agent drove which tab. Only the newest panel was linked, a panel stopped beating once its tab left the
front (so an agent at work in a tab the person left lost it after 90 s), a message typed in a second tab's panel joined
the first tab's run, and "Nova sessão" did nothing while the agent worked. Reviewed with a second model before building.

- **One link per open panel.** A link's row is keyed by its panel (`tab-link:<org>:<user>:<linkId>`, `setTabLink`,
  `dropTabLink`), and every open panel beats every 25 s whether its tab is in front or not, saying which (`front`).
- **A run acts in the tab its message came from.** The panel posts with `tabLink` (its link's id), stored as
  `meta.tabLink` (only with `fromBrowser`, only a UUID). The person-browser tools read the run's trigger
  (`runTabLink` in `person-browser/tools.ts`) and ask `tabLinkOf` for that panel alone: when it closed, the run has no
  browser of the person's, and no other tab stands in for it. A run asked from elsewhere (the app, a phone) takes the
  panel in front, else the one that beat last. What a run already read of a page is kept per panel too.
- **Each tab's message starts its own run.** `joinsRun` (`run-scope.ts`) lets a message with a `tabLink` join only a
  run whose trigger came from the same panel, or from no panel: two tabs asking the same agent work side by side.
- **Colour and name.** Each panel's session gets a colour of Chrome's tab groups (`sessionColor` in
  `background/grouping.ts`: green first, then the first one no other DougBot group in the window shows, grey and red
  last), and the tab an agent works in goes into a group of that session's own, named after the work
  (`taskTitle`, cut at 28 characters) and renamed when a new task begins. The panel's head shows a dot of the same colour
  beside the workspace's name.
- **Parar is the session's.** Parar in a panel, or on a tab's notch, lets go of that panel's tabs only
  (`stopTabByUser`); the status page's Parar todos and Chrome's debugging bar still stop every one.
- **A session is a thread of the DM.** The panel's first message carries `panelSession` (stored as
  `meta.panelSession`, only with `fromBrowser` and no `threadId`); every later one goes with `threadId` set to it. Its
  runs reply in that thread (`repliesInThreadSql`, `isPanelSession` in `run-scope.ts`), a session's root joins no run
  already at work (`joinsRun`), the run's context leaves out the DM's main timeline and the other sessions
  (`panelSessionRootSql` in `context.ts`), and a CLI brain never resumes the DM's own session for it (`panelSessionRoot`
  in `brains/select.ts`). Two sessions with the same agent are as apart as two conversations; the agent's memory stays
  one. A voice message keeps the same (`voice_clips.browser`: `tabLink`, `panelSession`), and the panel takes a session
  it started that way as its own when the transcript lands.
- **"Nova sessão" and the list of sessions.** "Nova sessão" empties the panel and the next message starts a new
  session; while the agent works, the new session goes to a new tab with the panel open beside it, so the work under
  way keeps its tab (Chrome opens a side panel only on a click: checked in a real Chrome; when that tab opens is
  changed below, "A new session waits for its task"). The
  list (`GET …/panel-sessions`, `panelSessions` in `person-browser/sessions.ts`) shows the person's sessions with every
  agent, newest activity first, a ring while one works and a still dot while one waits on them, and the colour of the
  tab that holds it (the service worker keeps which session each tab's panel shows: `setTabSession`). A click goes to
  that tab, else opens the session here when this tab holds none, or in a new tab when it holds one (one session per
  tab, as below). A panel reloaded keeps its session
  (`chrome.storage.session`).
- **An agent opens sessions in new tabs.** `person_browser_open_sessions` (up to 4: a task each, an optional site, the
  agent that does it) shows a card over the panel's composer with each session; Abrir opens a tab and its panel per
  session and sends the task there as the person's first message, Agora não (or three minutes without an answer) opens
  none. Each session carries a one-use token (`offerOpenedSessions`, ten minutes, `tab-open:<token>`), which the post
  turns into `meta.openedBy` (`takeOpenedSession`). It is offered only in a panel session a person started: a session an
  agent opened opens no more (`mayOpenSessions`), and the person's click on Abrir is the yes to every task.
- **Several panels, kept apart (after a second review).** The service worker keeps what each panel says of its agents
  apart (`panelStates` in `background.ts`: allowed, working, a question on screen, notes), so one panel's Parar or
  closing never clears another tab's notch or its Aprovar; a panel that closes lets go of its own tab at once. Abrir
  opens every tab and panel first, one right after the other inside the click, then brings each to the front until it
  takes its task (`openSessionTabs`); the panel answers which ones opened (`openedAt`), the proof names only those, and
  the tokens of the rest are dropped (`dropOpenedSessions`). A token's row names its workspace and person, so nobody
  else can find or spend it, and it is spent only once the message is sure to be written. The new panel sends its task
  only after its link is on the server and its socket is open. A message typed in the app never joins a panel
  session's run (`notPanelSession` in `run-scope.ts`), a session waiting on an approval shows its dot, an agent offers
  only agents the person may talk to, two messages sent before the first comes back make one session, and an Aprovar
  on screen stays until it is answered (the agent's 15 s quiet no longer hides it).
- **A new session waits for its task (after the first person's use).** "Nova sessão" no longer opens a blank tab at
  once: the panel shows a draft over this tab's session, which keeps running underneath if it works, so the person
  writes the next test on the page they are on. Sending it opens a tab of that same page right beside this one, whose
  panel starts the session with the message (QA mode kept) and gets its own colour; "Voltar à sessão desta aba" drops
  the draft. This holds with the agent idle too: a session keeps its tab, and a new one started in it acted in the
  older one's page, which read as the agent mixing two sessions up. Picking another agent at the top does the same
  (its draft, sent in a new tab). Only a tab with no session yet starts it here (`holdsSession`, `startSession`,
  `openDraft`, `sendDraft` in `panel.ts`).
- **The Doug on the tab (after the first person's use).** Chrome draws nothing of an extension's in the tab strip (a
  group has only a name and one of nine colours), so the page's own icon says it: while an agent has a tab, the page
  status script puts the site's icons aside and shows the DougBot logo, with a green dot while it waits on the person,
  and puts them back as they were when the agent lets go (`showDougIcon`, `restoreSiteIcons` in
  `content/page-status.ts`). While a page loads Chrome shows its own spinner there instead.

## Addendum 2026-12-13: a request starts from the page it was asked on

A person asked the panel on WhatsApp Web "me ajuda a responder isso aqui". The run took 2 min 15 s for a reply it had
all it needed for at the first turn: its first two reads asked for `find` beside `full` and got a dozen lines of the
chat list back, without the open conversation; it then scrolled, clicked a dialog open, was refused WhatsApp Web in
the person's own browser by `person_browser_task`, and was offered the WhatsApp connector before reopening the tab.

- **The page's words go with the request.** The panel's composer asks about its tab ("Ask for something on this
  page…"), so each message carries the tab's selection and readable text (`readPage` run in the tab by `readTab` in
  `panel.ts`, at most 800 ms, else the address alone), checked by `cleanRead` and the engine's `cleanPageRef` as any
  page. It reaches no one the agent couldn't already read from: the panel's link lets the agent read that tab.
  `pageRefLine` tells an agent of a `fromBrowser` message to start from those words and read the tab again
  (`person_browser_read`) only to act on it or for what isn't there. This replaces, in the per-tab panel, the
  framed app's "the page goes only when the person says so" (doug-0078): asking in a tab's own panel says so.
- **`full` is the whole page.** `person_browser_read` with `full` returns all of it even beside a `find`; `find` alone
  still narrows it through the judge.
- **The person's own browser is theirs.** `browserOpens` (`tools/connector-first.ts`) reads only the agent's browser
  tools, so neither WhatsApp Web's refusal (doug-0001) nor the connector suggested first (doug-0074) stands in the way
  of `person_browser_task` or `person_browser_do`: the person is signed in there and watches every step, and both
  guards are about a browser nobody watches.
