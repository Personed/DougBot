# doug-0055: The glass redesign (web), the five places, and calls from the conversation

Status: accepted. This instance's own. 2026-11-21. The owner approved the mockups round by round (desktop and phone,
dark and light). The phone app follows in its own change on the same rules. Builds on doug-0045 (simple mode, its
addendum of 2026-11-21 below makes Modo Dev of it), doug-0044 (backstage), doug-0046 (a conversation without technique),
doug-0035-phone-calls, ADR doug-0006 (live voice), ADR 9001 (the approval portal) and ADR 0135 (widgets).

## Context

The app grew a sidebar of tools, a header of icons per conversation and some 25 settings. People who are not technical
open it to talk with their agents and decide what the agents ask. The owner asked for an app "10x simpler" that still
shows every tool, looks premium (frosted glass with a lit rim, only the brand's colors) and stays light on any device.

## Decision

1. **Five places.** Conversas, Portal, Decisões, Revisão and Ferramentas (`packages/client/src/lib/places.ts`: the
   places, the pages each holds, Ferramentas' tiles). On the web they lead the left glass sidebar under the logo and
   "Procurar ou pedir" (⌘K), then the roster: Fixado (the Doug and the agents the person pinned), Clientes (the
   channels) and Time (agents, then the people one talks to). Decisões counts what waits on the person; Portal and
   Revisão show a dot while something waits there. Portal shows only where the workspace has the approval portal and
   Revisão only on a server with video review: a place that would open on nothing isn't listed. The rail and a
   personal workspace keep their own sidebar.
2. **Nothing is gone.** Every tool that had a row is a tile of Ferramentas (`/org/{orgId}/tools`, `ToolsPage.tsx`):
   Tarefas, Rotinas, Arquivos, Agenda, WhatsApp, Painéis, Mídia, Time, Quadros, Wiki, Gerenciador, Propostas and
   Notificações, each hidden where an admin took it out of the workspace, plus **Memória** (below). Every address still
   opens what it names. A tile carries the count of what waits in it (Tarefas its missions waiting on the person,
   Propostas, Notificações).
3. **The person at the foot.** Their face and name open their menu (and from it the workspaces'); the gear opens
   Ajustes; Agora and the bell (while something is unread) stand beside them.
4. **Ajustes in five sections**: Geral (a list of the workspace's own pages, the theme, notifications, Modo Dev),
   Pessoas e agentes, Apps conectados, IA e plano, Sua conta. Modo Dev adds Desenvolvedor (MCP connectors, keys,
   webhooks, computers, tools per agent, the technical history, skills, the vault, storage, import). Modo Dev is
   doug-0045's choice renamed; its rule is `packages/client/src/lib/simple-mode.ts` (see that ADR's addendum).
5. **Conversas, the home**: its title, then a row of widgets that swipes sideways, two to a page, with dots
   (`HomeWidgets.tsx`, rule `lib/home-widgets.ts`; what else the home holds is the 2026-11-23 addendum). Decisões and Alterações (the clients' change requests) first.
   "Segure para editar" (or Editar): they jiggle, "−" removes, dragging reorders, "+ Widget" lists every widget, Pronto
   ends. Kept per person and workspace in `chatPrefs.homeWidgets` (no new column; `chatPrefsOf` keeps only known ids).
   Each widget reads what the app already reads (the waiting count, the portal's overview, the working runs, the
   calendar, reviews, routines, missions): no store of its own. Nothing else is on the page (the owner, 21 November
   2026): what Início held keeps its own page, **Meu Início** (`MyHomePage.tsx`, the person's home board at
   `/org/{orgId}/dashboards/home`, where a home widget's link also goes), and "Ao abrir o app" is a row of Ajustes ›
   Geral (`StartChoice`).
6. **The conversation**: the header ends in a glass pill with the pencil (a new session,
   docs/adr/doug-0056-conversation-sessions.md) and "···" (earlier sessions, "Me ligue", "Ligar para alguém"). Agents'
   words stand on the page beside a small face, the sender's name in Manrope 800; mine in a bubble (graphite in dark,
   pale green glass in light). The composer is one glass bar; at its right end, while it is empty, the green waveform
   starts live voice, and Send takes its place once there is text. The right pane (the agent's side column in a DM) is
   "Agora / Tela / Arquivos": the run at work with its steps in lay words (doug-0046's `toolPhrase`, simple unless the
   person chose technical), Parar and Dar uma ideia; the agent's computer; what the conversation made. With nothing at
   work, Agora shows the agent's page as before.
7. **Live voice from the composer** (`CallButton variant="composer"`, `apps/web/src/live-voice/`): in an agent's DM it
   calls that agent; in a channel it opens a voice room with the agents picked (the Doug by default in the picker);
   with no voice engine it says why and how to turn it on (the existing "needs a key" dialog). The header's handset
   moved there.
8. **A person asks the Doug for a phone call.** `POST /api/app/organizations/{orgId}/phone-calls` with `target` `me`
   (the person's own number, asked once and kept on their account: `person_phones`, `GET`/`PUT /api/app/account/phone`)
   or `other` (a number, a name, what the call is for), `GET …/phone-calls/ready` (ready, no line, not allowed, and
   whether this person can connect the line) and `GET …/phone-calls/{id}` (its progress and what was said). It goes
   through `packages/engine/src/phone-calls.ts`' rules, shared with the Doug's `phone_call` tool (`placePhoneCall`):
   owners and administrators only, an owner's line, the workspace's voice and the house voice's credits. The person's
   confirmation in the app is the approval the tool would have asked them for, and the audit log keeps it
   (`phone.call_requested`). The call shows in the conversation as a card (`meta.phoneCall`, the action card
   `phone_call`) that follows its progress and folds the transcript; what was said comes back to the Doug there as a
   notice, as for its own calls, and the Doug says what came of it. With no line, the dialog is a setup card: one tap to
   Ajustes › Voz for an owner, who to ask for anyone else. The phone app consumes the same routes through
   `packages/client` (`useRequestPhoneCall`, `usePhoneCall`, `usePhoneCallReadiness`, `useMyPhoneNumber`).
9. **Decisões** is the waiting page with its tabs (approvals, connection requests and the rest that waits on the
   person, then Pedidos de autorização and Propostas), and the clients' change requests read from the portal's
   overview. No parallel store.
10. **The Cronograma estratégico** keeps the board it had (cards and lists move by mouse, finger and keyboard, lists
    renamed in place, a card edited in its own dialog: title, description, dates, labels, checklist, members), drawn as
    the mockup's Trello: glass lists, cards with their labels on top, title, the stage as a dot and its word, the
    badges and the members; no covers. "Abrir no portal" moved into the card's menu.
11. **Only the brand's colors.** Black and neutrals, silver, the lime family. Blue and teal leave the tokens (info is
    silver); the portal's stages are lime, silver and graphite. Agents keep their own colored faces; the Doug's face
    everywhere is the official logo (the green piece with the Doug peeking from the corner), drawn by the app icons'
    drawer and generated into `packages/ui/src/brand/doug-logo.gen.ts` (`scripts/doug-logo.ts`).
12. **The glass is faked, for speed** (`packages/ui/src/styles/vidro.css`): a translucent gradient over an opaque base
    of the ground's color, the rim as a gradient border (`border-box`) and an inner highlight in one box-shadow; no
    pseudo-element, no extra DOM, no `backdrop-filter` on panels, rows, cards or buttons. The ground is one static
    gradient on the body. Real blur stays only on what floats over moving content (menus, dialogs, the composer's
    popovers), as before. The widgets' swipe is the browser's snap scroll (the compositor moves it); the jiggle and the
    dots animate only transform and opacity. `prefers-reduced-transparency` turns the glass into solid fills,
    `prefers-reduced-motion` stops what moves.

13. **Names in display case.** An agent named in capitals (ROSA, SONY) shows as Rosa and Sony wherever the app lists
    it (`shownName` in `packages/client/src/lib/shown-name.ts`, applied by the directory); the stored name is kept.
14. **No pixel look anywhere.** Doug already draws no pixel skies, dithered horizons or dithered charts
    (`PIXEL_ART` off in `packages/ui/src/brand/doug.ts`: charts are a line and a wash of glass); the last pixel
    pattern, the dashboard's empty cell, is quiet glass now. **Memória** (`/org/{orgId}/memory`, `MemoriesPage.tsx`) is
    the team's memories as a constellation in that language: a small title with a small search, a chip per agent, each
    agent's face with its memories as dots in rings around it, drawn smooth in SVG on a glass panel, silver with the
    lime for what was used today, then what was learned lately and what is used most. Every dot's and every name's
    place is `memorySky` (`packages/client/src/lib/memory-sky.ts`, shared with the phone): names are placed only where
    they touch no other name, face or dot and stay inside the panel, else left out (the memory still shows on hover,
    focus and in the lists); the first ring leaves the room under a face for its name; at the phone's width the
    clusters go in two columns and the panel grows to fit.

## Consequences

- Tests that looked for the old tool rows in the sidebar, the head with the person on top, or "Mostrar opções
  avançadas" in Sua conta changed with them.
- The new words are under `places.*` in every ready language.
- What stays as it was, on purpose: the search icon in a conversation's header (the mock leaves it out; finding in a
  conversation is used daily), the conversation's own threads, pins, settings and members buttons in a channel's
  header (features with no other way in), the labels' and clients' colors the team picked in the portal (their data,
  not decoration), and the Portal overview's layout (restyled, not yet the mock's one card per client with a ring).
- The phone app adopts the same places, settings, widgets, routes and `memorySky` in its own change.
- How close each screen comes to the approved mockups, and what still differs and why, is recorded with the change
  (the owner's bar is 90 of 100 per screen).

## Addendum, 21 November 2026: the mock wins

The owner chose the mockups over what an earlier pass kept, for a build that goes to outside testers:

1. **The composer says who the message goes to**: "Fale com o Doug", "Fale com Café Aurora" (`places.composer`,
   with the agent's grammatical gender). It replaces the older "never the header's name again".
2. **Headers as the mock.** An agent's conversation: the side panel's toggle and the glass pill. A group: two of its
   agents' faces and who is in it, then "Portal do cliente" and "Cronograma" when the group is a portal client's room,
   then the pill. Search, threads, pins, the members column and the group's settings moved into the pill's "···" and
   open where their icons did (threads and pins under an invisible anchor at the header's end, the search through the
   header search's own field; the workspace search stays ⌘K in the sidebar). No column ties a channel to a portal
   client: a client whose name or key the group's name holds is its room (`usePortalClientOf` in `ChannelHeader.tsx`);
   none matching, no pills.
3. **Decisões** reads as the mock: chips by kind and the two-column glass rows, the clients' change requests one per
   request, the team's ideas under them; the old tabs' views stay on the page.
4. **Cronograma**: "Cronograma | Materiais", then "Quadro | Calendário"; the board by stage, what was posted and
   "Subir para aprovação" are in the tabs' "···".
5. **Portal and Revisão** open on the mock's pages (`PortalHome.tsx`: client cards with their mark, ring and last
   visit, the last client reply; `ReviewHome.tsx`: the first piece waiting, its player, timeline pins and comments,
   Aprovar and Comentar no vídeo). The old overview is `?view=board`, the review list `?view=list`.
6. **The steps survive a reload**: `GET …/channels/{id}/active-runs` carries each running run's latest calls (`work`:
   the fields the task manager's steps show, never a tool's input or output), and the app hydrates its live work from
   them, so the "Agora" pane shows the steps after a reload instead of "pensando…".
7. **The workspace switcher** on top of a team's sidebar: a clear glass pill with the logo, the workspace and "TALOS
   · N workspaces"; its list shows every workspace of every account signed in here, unread counts, the current one
   checked, and "Adicionar workspace ou entrar em outra conta". The collapse shows beside it on hover.
8. **No ready-made suggestion chips** under an empty conversation.
9. **Demo data for comparisons**: `apps/server/scripts/vidro-demo-seed.ts` adds the mock's states to a screenshot
   database (a run at work with steps, decisions waiting with pictures, clients' change requests, a dated Cronograma,
   a review with two comments). Demo only: it is never run by the server.

## Addendum, 21 November 2026: the desktop apps

The Mac and Windows apps load the site (ADR 0036), so they take the redesign with it; their own pieces follow it too:

1. **The title bar is glass on the page's ground**, no hairline: the sidebar toggle with back and forward in one pill,
   the workspace switcher (its one-line form, moved here from the sidebar's top, which then starts with the places),
   "Procurar ou pedir" with ⌘K centred on the window (the sidebar's own search row goes), Agora at the end.
2. **On a Mac** the system's three buttons float over the bar's left end, as before. **On Windows** the window now has
   no frame (`decorations(false)` in `main_window.rs`, the system's shadow and edges kept) and the page draws
   minimize, maximize or restore and close at the bar's right end, in Windows' widths, close turning red under the
   pointer. The main window's capability gains `core:window:allow-minimize`, `allow-toggle-maximize` and
   `allow-close` for that, and nothing else. Outside the workspace (sign-in, onboarding) the drag strip carries the same
   buttons, and the sign-in's language picker sits under it. Linux keeps the system's title bar.
3. **Menus** (the right-click menu, selects, popovers, toasts) are the redesign's glass, nearly opaque so nothing under
   them reads through their words.
4. **The menu bar and tray icons are the official logo**, the peek icon: on a Mac a template of the tile with the
   Doug's head cut out and his eyes left in the cut, one per state (asleep when paused, looking aside at work, faint
   offline, a badge in the solid top-right corner for an update, a browser in use or a person needed); on Windows and
   Linux the peek icon in color (`apps/desktop/scripts/icons.ts`, `icons/tray/color.png`).
5. **The first load is the app's opening**: index.html's boot screen and the workspace's loading screen
   (`BootSplash`) show the green tile popping up from small with a soft lime glow, the official logo in it and the
   product's name under it, then a slow breath; the pixel sky that was there is gone. The app's own windows (the
   popover, Preferences, the cover that opens the window) follow the same glass in `apps/desktop`.

## Addendum, 23 November 2026: Início keeps what it held

The owner meant the redesign to change how the home looks, not what it holds: §5's "nothing else is on the page" is
withdrawn. The home (`/org/{orgId}/home`, `HomePage.tsx`) is Início as before the redesign (ADR 0108: the greeting,
Personalizar and "Ao abrir o app", the team's agenda, my tasks, what waits on me and who works, what got done, what
comes next, the mural of my home board), drawn in the glass, with the row of widgets under the greeting and, at a phone's
width, the roster the sidebar holds on a wide window. Meu Início as a page of its own is gone: the home board opens on
Início again (`DashboardPage` sends it there, as before), unless Início shows another board (ADR 0135 §18).

## Addendum, 27 November 2026: the microphone records a voice message

The owner wants the composer's microphone to work as WhatsApp's: tap it, a wave shows while it records, and what was
said goes as audio. Where the workspace has voice messages (ADR 0100: `voiceAvailable` and `voiceMessages`), the
conversation hands the composer no dictation (`ChannelPage.tsx`), so its microphone opens the recorder (its wave,
pause, listen, discard, send) and the take is sent as a voice message; the agent reads its words as with any voice
message. Dictation stays where there are no voice messages (the browser's own recognition), so a workspace without them
still has a microphone.

## Addendum, 27 November 2026: the last pixels go

The owner: "troca tudo que é pixel pela nossa ID visual". §14 said no pixel look anywhere, but some marks still drew
on a canvas in dither or in square cells whatever `PIXEL_ART` said. They are plain elements in the identity's language
now, the same information in the same places and sizes: round-ended bars, dots and pills of silver glass, the lime
(`--db-verde-acento`) only for what happens now (a run at work, today, a done criterion or plan item, the time a
request has left), `--danger` for a failure and `--warn` for a skip, never an agent's color (it stays on its face,
ui-polish rule 44). Motion is a soft light that glides or breathes, and stands still under reduced motion.

- `packages/ui/src/components/RunPixels.tsx` (the names stay, so callers keep working; `color`, `eyes` and `who` no
  longer tint anything): a routine's runs (`RunStrip`), its lane on the horizon (`RunLane`, the bot still on the next
  run), one run (`RunMark`), the legend (`RunKey`), an agent's month (`MonthRuns`), the browser's steps
  (`BrowserStrip`, `BrowserMark`), a task's acceptance criteria (`CriteriaPixels`: a pill each, lime when done), a
  mission's plan (`PlanStrip`: done lime, doing a lime light gliding through, waiting a breathing lime ring, stopped a
  still silver ring), a request's fuse (`ExpiryFuse`), the closed browser's page (`PageSilhouette`). The canvas helpers
  the pixel art still uses moved to `canvas-kit.ts`; `planCellPixel` and the Bayer matrix there are gone.
- The tool review's levels (`ToolPixels.tsx`): shades of silver, the one asking for approval the ink, off an empty
  ring; the suggestion's spark a smooth four-pointed shape in lime.
- The card where an agent waits on a person (`CardSky`, `.ac-approval__sky[data-glow]`): a soft lime light from the
  card's top where the pixel sky drew nothing.
- The bursts (`pixelBurst`, `pixelConfetti` in `packages/ui/src/sky/burst.ts`, the setup checklist's): soft round
  sparks and petals in lime, silver and white at the screen's resolution. The feedback form's envelope is a smooth one.
- The phone: a widget's fill (`DitherShape`) is glass, and the plan's done segments and a run at work are the lime, as
  on the web.

What stays as it was: the agents' faces and stickers, people's portraits (ADR 0166), the app icons, the agent's cursor,
the providers' logos, a WhatsApp QR code (its pixels are the code), and the computers' and brains' portraits
(`ComputerPortrait`, `brain/portrait.js`), which are characters the way the agents' faces are.

## Addendum, 28 November 2026: opening light ("Abrir leve")

The owner asked for the desktop app's opening and loading to feel like a native Mac app: smooth, light, polished.
Frames of the opening showed what broke it: the cover left as soon as the site's root mounted, onto a window whose
conversations said "No conversation with that name." while they loaded, whose page was blank, and whose rail gained a
button a moment later; on a slow network the workspace's loading screen played a second Doug, hopping in a loop.

1. **The cover leaves once the first screen has its first data** (`pageReadyWhenSettled` in `apps/web/src/lib/desktop.ts`:
   nothing fetching for 80 ms), or 1.2 s after it painted on a slow network. It holds at least the intro (`OPENING`,
   600 ms in `cover.rs`, was 1 s) and its way out is 240 ms (was 260) on the kit's `--out` curve
   (docs/adr/doug-0078-motion-tokens.md, solved in script by `bezier` in `launch.ts`): the tile steps back 40 px to 90%
   and is gone by three quarters of it, the stage thins from 40 ms. No ease-in-out, no half-faded tile over the page.
2. **Under the cover the page is laid out as the workspace** (`ShellGhost`): in the app the workspace's pending screen is
   the shell's own panels (the conversations, the page, the rail, the title bar's pill) with shapes in them, shown at
   once (`pendingMs: 0`), never a second Doug. index.html's boot screen in the app keeps only its shapes, still: no
   hopping Doug and no frost drawn under the cover. On the web, with no cover, the opening stays as it was.
3. **Lists load as skeletons shaped like their rows**, never as their empty state: the conversations (`ConversationsLoading`,
   the Doug's 56 tile and 60 rows) and Início (`LabHome`: a card of three rows). What takes a skeleton's place fades up
   over it (`useAfterSkeleton`, `.ac-after-skeleton`: opacity, `--dur-base`, `--out`); the workspace replacing
   `ShellGhost` fills its panels the same way, the conversations first, the page 40 ms after, the rail 80 ms after
   (`.shell[data-arrives]`).
4. **One calm state on a slow network**: the skeletons' sheen crosses three times and stops, so nothing moves while the
   window waits or offscreen. Everything here is opacity and transform, once, and none of it runs with reduced motion.
