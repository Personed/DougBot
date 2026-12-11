# doug-0045: Simple mode by default, "Avançado" for the rest

Status: accepted. This instance's own. 2026-11-20. Builds on doug-0017 (lean agents), ADR 0159 (a personal
workspace's simpler view) and ADR 0184 (People holds the invitations). Web and desktop now (the desktop window shows the
web, ADR 0036); the phone in the addendum below.

## Context

The product is for small and medium companies, agencies and business owners with no technical background. An agent's
page, even lean (doug-0017), still opened on three actions, a checklist, what waits on someone, four facts and the day,
and Ajustes held about 25 cards. A team's settings listed six or seven entries with some 25 sections behind them. Most of
it is changed rarely, and much of it (rounds, twins, approval rules, databases, repositories, brakes, the access table)
means nothing to someone who only wants an agent to do a job.

## Decision

1. **Each person chooses, off by default.** "Mostrar opções avançadas" in Sua conta. It is kept as `advanced` in
   `organization_members.chat_prefs`, the jsonb that already holds each person's choices in a workspace on every device
   (how conversations look, Início's hidden sections, "Always send"). No new column and no migration: the stored value
   keeps only the keys this build knows (`chatPrefsOf`), the route validates it (`ChatPrefs` in the app API) and a
   change merges into what other devices saved. Per workspace, like the other choices there: an owner can see
   everything in one workspace and keep another simple.
2. **One rule for every app**, `packages/client/src/lib/simple-mode.ts`: `showsAdvanced`, the settings' short list and
   which entry holds which section in simple mode (`SIMPLE_SETTINGS`, `SIMPLE_SETTINGS_PARTS`), the agent's four
   blocks (`AGENT_SIMPLE_BLOCKS`) and the AI said exactly (`exactAi`, `exactAiLine`). A server from before the choice
   sends no `chatPrefs` and couldn't keep it, so there the screens stay as they were.
3. **An agent's page in simple mode shows four blocks** (`pages/agent/Front.tsx`): O que faz (its instructions, edited
   in place by admins, read by everyone else), Pode usar (its connected apps, and Conectar: for who may connect
   apps, the catalog and the same connect dialog as an agent's Connect card, doug-0039-connect-and-continue, right on
   the page, an app already connected opening who may use it; for an admin who may not, its access), IA (exact: "IA Claude · Modelo Opus 5.5 · Esforço alto", the effort only where its owner or an admin reads
   it and a model is chosen, and Trocar, the model picker) and Gasto (the month against its budget, or its plan's line,
   the same as Ajustes shows). A new agent's checklist and what waits on the viewer stay above them while there is
   any. Then "Avançado", which opens the rest of the front in place under the blocks (Ligar, Tarefas, Ajustes, who it
   answers to, its day; not a second line of what the blocks say), as on the phone: one step at a time, and Ajustes,
   the full page where everything else stays, one more. With the choice on, the page is doug-0017's front as it was.
4. **The settings in simple mode list four entries and Advanced**: Conta, Equipe (members, invitations and roles as its
   tabs), Apps conectados (the connectors alone) and Uso e plano (usage, with billing under it). Every other section the
   person may open is under Avançado, closed, at the end of the list. Who may open what (`allowed`) is unchanged; a
   member who can't manage roles sees no Cargos tab. Opening the settings with no section names the first entry, so they
   don't open inside Avançado. A personal workspace keeps its own short list (ADR 0159).
5. **Nothing is removed and every address still opens what it names.** `?tab=`, `?sec=` and `/settings/<section>`
   open the full page or the section whatever the choice; a section under Avançado opens with Avançado expanded.

## Consequences

- The words of the four entries and blocks are new keys (`simpleMode.*`); the existing sections keep their names in
  their own headers and tabs.
- "Simple" also names `simpleScreens` (how agents talk and what a message's details show, `agentStyle`). The two stay
  apart: one is about how much of an agent's work shows in the conversation, the other about how many settings show.
- Not done here: moving cards out of Ajustes. Ajustes is the place for
  everything, simple mode only decides what shows before it.

## Addendum 2026-11-20: the phone

The phone app reads the same rule (`packages/client/src/lib/simple-mode.ts`) and the same choice, so "Mostrar opções
avançadas" flipped on one device holds on the other.

- **The switch** is in Conta (`apps/mobile/src/features/me/AccountPage.tsx`), saved as it flips, with no row on a server
  that sends no `chatPrefs`.
- **The settings** (`WorkspaceScreen.tsx`): Conta, Equipe, Apps conectados and Uso e plano in one list, then Avançado, a
  screen of its own (`AdvancedScreen.tsx`) with every other section in the phone's groups and deleting the workspace.
  The list comes from the web's `settingsNav` with `SIMPLE_SETTINGS` (`simpleSections` in
  `apps/mobile/src/features/settings/logic.ts`). The phone has no tabs, so of `SIMPLE_SETTINGS_PARTS` it draws only
  Equipe's: Convites and Cargos are rows on the Members screen, for whoever opens them. Account's parts are rows of
  Você and the phone has no billing section, so those stay under Avançado. A personal workspace keeps its own list.
- **An agent's page** (`AgentProfileScreen.tsx`, `ProfileView.tsx`): the four blocks under the name, O que faz (Editar
  for who manages agents, a screen of its own, `agent-instructions/[id]`), Pode usar (Conectar opens the apps gallery,
  `/connectors`, as an agent's Connect card does, for who may connect apps; the access screen with that agent alone,
  `/settings/access?agent=`, for an admin who may not), IA (`exactAiLine`, Trocar for its owner and who manages agents) and
  Gasto (its share and its words, `spendWords`, tapping it opens its usage). Then Avançado, which opens the rest of the
  page in place (Ligar, Tarefas, Ajustes, who it answers to, its day): on the phone the rest is a short page, so it opens
  under the blocks instead of on another screen. Conversar stays at the foot either way.
- Every address still opens what it names.

## Addendum 2026-11-21: Modo Dev, the same choice, renamed and moved

With the redesign (docs/adr/doug-0055-redesign-vidro.md) the owner asked for a "Modo Dev": a per-person switch in
Ajustes › Geral that reveals a Desenvolvedor section with the technical settings, off by default, the other members
keeping the simple mode. It is this ADR's choice, renamed and moved; nothing about where it lives changes.

- **The same storage and rule.** Still `advanced` in `organization_members.chat_prefs`, still `showsAdvanced` in
  `packages/client/src/lib/simple-mode.ts` (`devModeOn` names it there). No new column, route or migration; a person who
  had "Mostrar opções avançadas" on has Modo Dev on.
- **The switch** moved from Sua conta to the end of Geral (`StartSection` in
  `apps/web/src/components/settings/SettingsLists.tsx`), and Desenvolvedor repeats it.
- **The settings list** is `SIMPLE_SETTINGS`, now the redesign's five: Geral (`start`, a list of the workspace's own
  pages), Pessoas e agentes, Apps conectados, IA e plano, Sua conta; Modo Dev adds Desenvolvedor (`DEV_SETTINGS`, its
  rows in `DEV_ROWS`). `SIMPLE_SETTINGS_PARTS` says which entry holds each section: the technical ones are
  Desenvolvedor's, and without Modo Dev they leave the list (no Avançado group in a team's workspace) and still open by
  their address, under Geral. Geral and Desenvolvedor are lists of rows (`LIST_ENTRIES`), not tabs. A personal
  workspace keeps its own list.
- **An agent's page** keeps following the choice (`showsAdvanced`): the four blocks without Modo Dev, everything with
  it.

## Addendum 2026-11-26: the lab's shape, by default

The owner: production is beautiful but heavy, and people get lost in it; the lab (the 0.79 web client) has far fewer
things to click and choose, and its experience is the one to have here, rebuilt on this app's kit, page by page. Its
layout was approved from a screenshot.

1. **One rule, `labShape`** (`packages/client/src/lib/simple-mode.ts`): a workspace where the person hasn't turned
   on Modo Dev, a team's and a personal one alike (a personal one first kept its own sidebar, ADR 0159, and now takes
   the same shape). That is every person by default, since Modo Dev is off by default. Modo Dev keeps the full app as
   it was, and a server from before the choice keeps everything. No agent logic changes. The server's one change is a field of the person's saved sidebar view (§2).
2. **The shell** (`apps/web/src/components/lab/LabShell.tsx`, `apps/web/src/lab.css`, set by the workspace's route as
   `html[data-shape="lab"]`):
   - **On the left, the conversations, one list as a chat app's.** The workspace and its switcher on top (the
     workspaces of every account, adding one last) with the collapse. Under it a search over the list, with a filter
     (everything, agents, people, groups) and the round "+" (a new message, a new group, a new agent). Then Todas and
     Não lidas. Then one list, each conversation (an agent, a person, a group) with its face, its time and its last
     line:
     - **Pinned first.** The Doug leads them as a row with a quiet accent of its color (no tile), then what the
       person pinned from a row's "⋯" (Fixar no topo), newest first. Pins are the person's existing ones
       (`SidebarView.pins`, five of each kind, on day one their own agents).
     - **Then everything else by its last message, newest on top.** No Grupos or Pessoas sections.
     - **Sections only for the person's own categories.** A row's "⋯" moves it into one ("Mover para categoria", or
       a new one), the list's options make one, a category's "⋯" renames or deletes it (its conversations go back to
       the list). They are the person's alone, on every device: one more field of the saved sidebar view,
       `SidebarView.folders` (`packages/engine/src/sidebar-items.ts`, read by `sidebarViewOf`: at most 20, names of 40,
       each conversation as `a:`, `p:` or `c:` and its id, in one category). The workspace's channel categories and
       agent groups (ADR 0080, 0083) stay the full sidebar's. The rules are `packages/client/src/lib/lab-list.ts`.
   - **The page** in one rounded pane.
   - **On the right, a slim rail of few pages,** as the full app's dock was: Início, Revisão and Portal where the
     workspace has them, Arquivos and Time, in a round silver pill, the page it is on a quiet silver plate lit on its
     top edge. "…" holds Tarefas, Rotinas, Memória, Uso, Agenda, WhatsApp, Painéis and Mídia, then Apps
     (connectors), Ajuda and the other workspaces. Below, in a pill of its own, the notifications and the person's
     face, whose menu holds their settings and Sair.
   - **On a phone,** the conversations are the drawer and the pages a row at its foot.
3. **Out of the navigation** (their addresses still open them, and nothing on the server is removed):
   - **Decisões** (`/waiting`) **and Pedidos de autorização** (`/approvals`): a decision is made on its card in the
     agent's conversation, and a waiting one is a notification. In this shape an approval's or a proposal's notice
     opens that conversation at the card (`openTarget`'s `inConversation`), and Home lists what waits, each row
     opening the conversation it waits in.
   - **Propostas de melhoria** (`/proposals`): a notification only. The proposals link under a card leaves.
   - **Quadros** (`/kanban`): the clients' portal covers the boards' use.
   - **Wiki** (`/wiki`): its pages are Memória's notes (below).
   - **Atividade dos agentes** (`/task-manager`): what works shows on Home and in each conversation.
   - The palette (⌘K) leaves these pages out too, and opens a note in Memória.
4. **The conversation's header is the lab's.** Who it is with as a pill. Then the conversation's sessions as tabs:
   the current one with its title, "+" that starts a new session in one click, and "⌄" listing the earlier ones,
   each reopened on a click. On the right, how the agent thinks (model · effort, its picker) and the side panel's
   toggle. The lab's session tabs map onto this instance's conversation sessions
   (docs/adr/doug-0056-conversation-sessions.md), not onto threads: a session already is what the lab's is. The agent
   starts fresh with its memory and skills, a computer brain starts a new CLI session (`sessionFor` never resumes
   across a boundary), and the session it closed is compacted into knowledge. The web had stopped drawing them, so the
   screen now shows the current session only (`inCurrentSession` in `ChannelPage.tsx`), and the
   `conversation.session` event reads the list again. Threads keep their place inside a conversation.
5. **Home is "Esperando por você"** (`pages/LabHome.tsx`): what needs the person's answer, what they haven't read,
   what is in review, the agents at work and today's routines, as plain lists, each row opening where it lives. With
   Modo Dev, Início stays.
6. **Memória is one page like a notes app** (`/org/{orgId}/memory`, `pages/MemoryNotesPage.tsx`): the notes on the
   left with a search, the open note on the right, `[[links]]` that open the note they name and, under a note, the
   notes that link to it. The team's notes are the wiki's pages, with the same store and the same rules (who writes,
   versions, what the agents read). What each agent learned reads as one note per agent. Every other memory screen
   stays at its address, out of the navigation.
7. **Production's glass, without its costly parts.** The owner: beautiful, light, easy, flowing; the full look weighed
   over a working day. A flat first pass read too opaque, a light silver one was still too little, so the shape takes
   production's own glass recipe (doug.css), its tokens left as they are:
   - The chrome (the conversations, the rail and the conversation's header) and what floats (menus, popovers,
     dialogs, the composer) are production's translucent glass (`--db-vidro`), with its silver light from the top
     (`--dg-reflection`), its highlight edges (`--dg-edge`), its 18px blur with saturation and its soft drop, over
     production's ground.
   - Left out, as the costly or noisy parts: a blur on the dialog's scrim and on pieces inside the content, glows
     around green, anything stacked or animated behind. The content (the chat, lists, pages) stays a solid pane, so
     scrolling repaints no glass.
   - Motion at 100 to 150ms. Reduced motion stops what moves (the kit's own rule, and the shell's moves here).
   - The resets name what they reset instead of matching every element (`*`), since a universal rule is matched on
     every style recalculation.
   - A thin line sets the pinned block apart from the rest of the list.
8. **Measured** in headless Chrome on the demo workspace, at 1280×800 with the CPU throttled 4×, averaging five runs
   back to back on the same host (a shared machine, so the absolute numbers move from day to day, the gaps don't).
   Before is this branch's base, flat is the first pass of this addendum, silver the light silver glass of §7.

   | | before | flat | silver |
   | --- | --- | --- | --- |
   | Scrolling a conversation (240 frames): frames per second | 37.7 | 48.0 | 47.9 |
   | frame time, 95th percentile | 83 ms | 64 ms | 63 ms |
   | frames over 50 ms | 23 | 13 | 13 |
   | style | 1036 ms | 819 ms | 770 ms |
   | paint | 348 ms | 289 ms | 241 ms |
   | raster | 405 ms | 361 ms | 333 ms |
   | compositing | 1126 ms | 964 ms | 810 ms |
   | Switching conversations (8 times): frames per second | 15.2 | 16.3 | 18.0 |
   | frame time, 95th percentile | 227 ms | 313 ms | 183 ms |
   | first frame after the click | 671 ms | 667 ms | 614 ms |

   Switching is mostly the page's own script (12 s of it at 4×).

   With production's glass (§7), measured as medians of five rounds that take turns between the builds (the host was
   busier, so the three are compared only with each other):

   | | production | silver | production's glass |
   | --- | --- | --- | --- |
   | Scrolling a conversation: frames per second | 19.8 | 58.9 | 56.7 |
   | frame time, 95th percentile | 167 ms | 17 ms | 17 ms |
   | Switching conversations: frames per second | 7.5 | 14.8 | 9.7 |
   | first frame after the click | 762 ms | 555 ms | 661 ms |

   Scrolling keeps its gain: the glass sits only on the chrome, never under what scrolls. Switching pays for it: the
   conversations' glass is filtered again when the open row changes.
9. **An agent's page** lists nothing that waits on someone in this shape (its "Pedidos de autorização" and its
   proposals): they are decided on their cards in the conversation and said by a notification.
10. **The pages inside, as the lab's** (the lab web client's own pages as the spec, built on production's data, routes
    and components; Modo Dev keeps each page as it was):
    - **Revisão** (`pages/lab/LabReview.tsx`): the pieces as a grid by where they stand (to review, changes asked,
      approved), each with its picture, title, who made it, version, open notes and "Espera você", and "Mandar para
      revisão". A piece opens on its existing page, which already is the lab's piece view: the player, notes on a
      second, a stretch or a point, the versions, Aprovar and Pedir ajustes.
    - **Portal** (`pages/lab/LabPortal.tsx`): the clients as one list, each with what is for approval and in
      adjustment, its next post, "Aguardando o cliente" and its portal link to copy, and "Subir para aprovação". A
      client opens on its existing page, which holds what the lab's client view holds (its board, its schedule, its
      materials, what was posted).
    - **Arquivos**: the Drive's list under the search, with its folders, Lixeira, Nova pasta, Novo and Enviar arquivo.
      The choices the lab has no place for (arranging, grid or list, the filters by who, group, person and kind) leave
      the page.
    - **An agent's page** (`pages/agent/LabProfile.tsx`): the lab's compact profile, its face, name and role with
      Conversar, then groups of rows that say where each setting stands and open the tab or section that changes it:
      Cérebro, Sabe, Faz, Regras, and "Todos os ajustes". Simple mode's four blocks (§3) have no way left on the web
      and leave it. The phone keeps them.
    - **Ajustes and Conta**: the sections as a list of rows on one glass card, the open one on the rail's silver
      plate. The sections and what they hold stay.
    - **The Mac and Windows apps** (ADR 0036): the title bar sits on the lab's ground, the panes start under it, and
      the conversations' own collapse goes, the bar's toggle doing it. Nothing changes on the app's native side.
    - **WhatsApp** keeps its page: it already is the lab's inbox (the chats with a search, the conversation beside
      them, the number's settings), and it takes the shape's look.

## Addendum 2026-11-27: Revisão holds the decisions too

The owner: "Revisão podia ter não somente materiais pra revisar, mas decisões também." The lab's shape took the
separate Decisões page out of sight (§9: decisions are made on their cards in the conversation), which left no one
place for what waits on the person. Revisão becomes that place.

1. **Two parts**, the kit's tabs under the page's title: **Materiais** (the pieces, §10's grid, unchanged) and
   **Decisões** (the Decisões page's own list, `NotificationsPage waitingOnly` in its `embedded` form: no title of its
   own, the same chips, search, rows, cards and actions, so an approval, a secret, a question, a device's request, a
   client's change request and an idea of the team's are answered exactly as they are there, and a decided one leaves
   the list when its notice resolves). Only what this person may decide is in it: the list is the server's
   notifications waiting on them and the approvals and proposals they `canDecide`.
2. **It opens on the part with something waiting**, Decisões first when both have something, Materiais otherwise.
   The choice is made once, when both counts are known, so deciding the last decision never moves the page; nothing
   is remembered between visits. A link may name the part (`/review?part=decisions`).
3. **The rail's Revisão counts both**: its dot shows when a piece is in review or a decision waits on the person
   (`useDecisionsCount`, the one count the sidebar's Decisões, the home's widget and the phone's tab bar read), and its
   accessible name says each ("Revisão · Materiais em revisão: 2, Decisões esperando você: 3").
4. **Old links keep working.** `/waiting` (the Decisões page) opens Revisão › Decisões in this shape and stays the page
   it was in Modo Dev. `/approvals` keeps its page in both: it holds what Revisão doesn't (one request read in full
   beside the list from `?open=<id>`, the decided history), and the notices that link to a request land there.

## Addendum 2026-12-03: directional specular bevels, tactile depth layers, light-mode glass and edge clearance

While keeping the layout of Addendum 2026-11-26 intact (conversations sidebar on the left, solid scrollable page pane in
the middle, slim floating rail on the right) and keeping Modo Dev (`vidro.css`) unchanged, `apps/web/src/lab.css` and
`apps/web/src/pages/lab-home.css` refine the glass material in both themes:

1. **Explicit light and dark specular tokens.** Previously `--lab-silver-rim` derived from `--dg-luz`, which flips to
   `#0a0a0a` in `[data-theme="light"]` (`packages/ui/src/styles/talos-tokens.css`), turning light-mode reflections dark
   grey. `html[data-shape="lab"][data-theme="light"]` now declares crisp `#ffffff` specular bevels (`--lab-glass-rim`,
   `--lab-pane-rim`, `--lab-lens-shadow`, `--lab-card-rim`) over a cool silver-ice ground (`#dfe5ea`).
2. **Directional `border-box` bevels without scrolling blur.** Chrome containers (`.lab-side`, `.lab-rail__group`,
   `.lab-head`), `.ac-composer`, `.settings__nav`, and Bento tiles (`.lab-mural__tile`) use layered `padding-box` /
   `border-box` gradients and top specular highlights. `.shell__pages` keeps its solid pane (`::before { content: none }`,
   no `backdrop-filter`) so conversation and list scrolling retain §8 performance.
3. **Three depth layers.** Recessed wells (`.lab-side__search`, `.lab-sessions__tab`, desktop `.titlebar__search`),
   elevated luminous lenses (`.lab-side__doug`, active `.lab-side__row`, `.lab-head__pill`, active `.lab-rail__button`,
   active `.settings__link`), and tactile lime CTAs (`.lab-side__new`, `.ac-btn--primary`, `.vd-voice`, active
   `.ac-composer__send`).
4. **Generous edge clearance and reduced-motion-safe motion.** `.lab-side__doug` increases inner clearance (`16px 24px`,
   `min-width: 128px`) alongside roomier rows, header pills, session tabs, and Bento tiles (`20px 22px`). Premium
   interactions are driven by lightweight hooks in `apps/web/src/components/lab/lab-motion.ts`:
   - Sliding active glass lens (`.lab-rail__lens`) across `.lab-rail__group` and sliding tab underline
     (`.lab-side__tab-indicator`) in `.lab-side__tablist` using `measureIndicator` / `useSlidingIndicator`.
   - Passive `requestAnimationFrame`-coalesced mouse specular spotlight (`useSpecularPointer`) setting `--spec-x` /
     `--spec-y` on `.lab-side__doug`, `.lab-mural__tile`, and `.ac-composer`, plus a tactile ready border highlight on
     `.ac-composer:has(.ac-composer__send[data-ready])`.
   - Origin-aware spring pop (`var(--spring)`) on `.ac-popover` / `.ac-menu` via Radix transform-origin vars.
   - Staggered Bento tile entrance (`--tile-delay`) in `apps/web/src/pages/lab-home.css` via `@starting-style`.
   All transitions, keyframes, and pointer tracking honor `prefers-reduced-motion: reduce` and
   `prefers-reduced-transparency: reduce`.
5. **Cross-platform alignment across Desktop and Mobile.** `apps/desktop/src/lab.css` mirrors the same directional
   specular `border-box` bevels, `#ffffff` light-mode highlights, and inner clearances across native windows (`.dk-pop`,
   `.dk-pbody`, `.dk-card`, `.dk-pnav`), while Desktop's main conversation view loads Web `LabShell` directly. On mobile,
   `apps/mobile/src/ui/glass-look.ts` upgrades flat single-color rims to zero-cost directional per-side specular borders
   (`#FFFFFF` top bevel in Light Mode, bright translucent top bevel in Dark Mode, zero `boxShadow`), and
   `apps/mobile/src/ui/Composer.tsx` + `apps/mobile/src/features/chat/ChatScreen.tsx` align the `"Fale com o Doug"`
   pill with Web's composer: a 56pt glass pill with generous 6pt clearance around the quiet microphone and tactile lime
   live-voice waveform button side-by-side (hiding smoothly when typing, attaching files, or recording).

## Addendum 2026-12-04: Mobile UI Kit Specular Depth, Edge-Clearance & Spring Motion Parity

Extended the Web `LabShell` three-layer depth, specular clarity, edge-clearance, and motion grammar across the shared
mobile UI kit (`apps/mobile/src/ui/` and shell chrome), keeping zero per-frame offscreen GPU layers (zero `boxShadow`
or `BlurView` inside scroll lists):

1. **Three tactile depth layers (`glass-look.ts`, `surfaces.ts`).** Added `GlassKind` `"well"` (recessed `#0E100F` /
   `#E6E9E4` fill with inverted bottom specular catchlight) and `focusRim(scheme)` for focused inputs, differentiated
   Light `plate` (`#F3F5F2`) from elevated `clear` (`#F8F9F7`), and gave `panelSurface`, `pillSurface`, `chosenSurface`,
   and `chosenBorder` directional per-side rims without `boxShadow`.
2. **Legacy `boxShadow` removal and specular controls.** Upgraded `Card`, `OptionTile` (`PressScale` + sunken `well` +
   lime check badge), `HoldButton`, `Toggle`, `Chip`, `Token`, `Filters`, `SearchField`, `TabScreen` (`TitleRow` /
   `SmallSearchField`), `GlassMenu`, `Grouped`, `Toast`, `Sheet`, and `Composer` suggestion pills/toolbar to use zero-cost
   per-side specular rims and generous inner clearances (`Button.md` 44pt/18pt padding, `SearchField` 15pt, `Filters`
   14pt, `FloatingMenu` 16pt, `ToolsScreen` `CARD_PAD`, `Toast` `SCREEN_X`).
3. **Reduced-motion-safe springs (`mass: 1`).** Upgraded `Segmented` sliding lens, `TabScreen` inline search expansion,
   `FloatingMenu` popover entrance (migrated from deprecated `runOnJS` to `scheduleOnRN`), `Toast` entrance, and
   `HomeDailyBar` chevron rotation/drawer fade to Reanimated `withSpring(..., { mass: 1, ... })` guarded by
   `reducedMotion`.

## Addendum 2026-12-04: Conversas on the phone starts with the list

The owner, on the phone's home: the names were too small, the previews too big, and the screen full and heavy. A first
pass that only resized the rows and added chips read as the same screen. This one, approved for the launch build:

1. **The list starts the screen.** No title in sight (the tab bar says "Conversas"; screen readers still hear it), the
   search alone on its row (`TabScreen` `titleless`). "Hoje" is no longer a bar over the list: it is a small count beside
   the workspace's name (`HojeBadge`), and its sheet holds the day (`HomeDailyBar` `panel`) under its title, after the
   notices that stopped someone's work. The AI account at its limit and the computer offline with agents waiting move
   there from the top of the list, counted in the badge. Nothing pushes the conversations down: at least seven show on
   an iPhone 15. Modo Dev keeps its sections, its title and its notices where they were.
2. **A conversation's row as a chat app's** (`ListRow` `compact`, every list of conversations): a 54 face, the name at
   17 semibold, one line of preview at 15 in the quiet tone, the time small at the right and green when something is
   new, the unread ball with its count, no hairlines, and no presence dot on an agent (its words say what it does).
   With the largest system text the row's words grow at most twice, the name wrapping rather than ending in "…".
3. **Categories show once the person makes them.** Without one, no strip over the list; with one, a thin strip of chips
   over it, Todas, Não lidas, the person's categories (held: Editar, Excluir) and "+". The first comes from a
   conversation's long press ("Mover para categoria", then "Nova categoria"). A category is made or edited on one screen,
   its name and its conversations ticked under Agentes, Grupos and Pessoas (`CategoryEditScreen`, the same conversations
   as the list, `useLabSource`). They are the web's tabs, `SidebarView.folders`, saved on the server.
4. **An older app no longer empties them.** `setMySidebarView` keeps the saved `folders` and `hiddenAgents` when a
   request leaves them out (an app from before them pinning a conversation sent the view without them, and the server
   read the absence as empty).
5. **A page's title stays whole.** Beside the small search while it fits, else the search takes a row of its own under
   it; titles grow at most twice with the system's text size ("Conversas" was cut to "Co…" at the largest size).

## Addendum 2026-12-04: Conversas from the owner's reference, in the kit's glass

The owner sent a picture of the home as a reference (not to copy), then, in front of the iPhone, asked for the kit's
glass and no black fills on the light stage, the faces without squares behind them, no AI account beside the title, and
a widget over the list that is useful and each person's own. This replaces points 1 to 3 above:

1. **The top bar** (every tab root, `TabTop`): one line, the workspace's own logo (TALOS's where it has none) and its
   name in bold with its chevron (a little smaller before it is cut on a narrow phone), then what waits on the person
   and their face, both on the system's Liquid Glass (`Glass liquid`). What waits left the tab bar for this bar at the
   owner's word (the notifications out of the bottom bar, up top): Notificações' bell (Decisões' check with Modo
   Dev, `noticesButton`), the count of what waits on its corner in the red the tab's badge had, opening the page pushed
   with its way back (`app/(app)/activity.tsx`, `NOTICES_ROUTE`). Never a tab hidden from the bar: expo-router draws a
   hidden tab alone, with no bar and no way back. The tab bar keeps four places (Conversas, Gestão, Revisão,
   Ferramentas), and Buscar is the system's search tab on iOS 26 (`role="search"`, `SEARCH_TAB_ROUTE`): a round button
   apart beside the tab bar that grows into the search field across the bar's place (`SearchTab`, the system's search
   bar). A phone's bar takes five items with it, so it shows only with four places or fewer (`searchTabShown`); with
   five, iOS put the fifth into "More". Where there is no search tab (Android, an iPhone before iOS 26, the web),
   Conversas has a field of its own under its title (`SearchUnderTitle`), so the top bar is the same on every phone: a
   round search up there beside the bell cut the workspace's name to "Estúdio …" on a 375 wide phone. The site at a
   phone's width follows (the phone browser's `PlacesTabBar`): four tabs, the bell in its top bar (`PhoneNotices`,
   `phone-places.ts`), held by `apps/web/test/mobile-tab-bar.test.tsx`'s parity with the app's places; the
   workspace's name there gives way before its chevron, a step smaller and only then "…". The system's glass
   only on this fixed bar: in the list it would be drawn again as it scrolls (docs/adr/doug-0070-native-chrome.md), so
   the list keeps the kit's flat glass. The launch's walk lands on the same logo (`TAB_LOGO`).
2. **"Hoje", closed until opened, over the title** (`TodayStrip`; the owner found the old widget row, always open,
   too close to what the app had before). One line of the kit's glass says what it holds in a few words: what stopped
   work first (an AI account at its limit, a computer offline: "Rosa parou"), then the counts of the person's own
   widgets that count something ("4 decisões · 1 alteração · 2 trabalhando", `todaySummary`), its dot amber while
   something stopped or waits. Opened: what stopped as a row whose sheet holds the notices whole (`StoppedRow`), then
   the person's widgets small in a row (the web's home widgets, the same choice kept on the server, drawn small by
   `MiniWidgets`), and the round "+" that chooses them. Open or closed is remembered on the phone (`STORED.todayOpen`).
   Then the large title "Conversas" and the chips, on the plain stage (`TabScreen` `large`: no carbon behind the top).
3. **Chips from the first day**: Todas, Não lidas, the person's categories and "+", the kit's own, so the way to make a
   category is in sight before the first one.
4. **A conversation's row**: the face alone at 56 with its presence badge, the name at 18 in bold with a dot when
   something is new, the preview at 15, the time in the code face, a thin line between rows from the words' edge. At
   its right only what the app knows (`rowStatus`, `features/chats/row-status.ts`): what waits on the person as a small
   glass button with the action's own word ("Publicar ↗", which opens it), the percent and bar of a planned work in the
   agent's own color (`botColor`), only where the run's plan counts its steps, "Em pausa · limite da IA" (or the AI
   down, the month's budget, its computer off) in place of the last line, and "OK" for an agent at rest that says in
   its own words what it watches over.
5. **Uso at a glance** (the owner, the same day): the usage ring at the top opens a sheet of its own (`UsageSheet`,
   `app/(app)/usage-sheet.tsx`, half the screen and all of it pulled up), not the page of settings: the account
   closest to its limit (`tightestAccount`, the ring's too), whose it is, where it stands in a sentence and who
   answers for it ("No limite até 21:54." then "Claude 2 está cobrindo. Rosa parou.": the person's first stand-in on
   that computer with room, `coverOf`, and the agents its AI limit alert says stopped), its windows as bars with when
   each renews, who is using it now with their part of the window, the other accounts one line each, and "Ver tudo"
   to IA e uso. On that page the open account shows its windows once (the closed row's bar repeated the 5 hours), an
   address by its start (`emailStart`), whose the accounts are once over the list when the same for all
   (`sharedOwner`), and parts of a window or money, never tokens (`shareFact`). A plan's bar is the lime while it has
   room, as the ring, then the meters' levels (`usePlanTone`); the agents' parts in the bar's own tone, never an
   agent's color.
6. **A tool's app is a place**: an app named among a tool's words is where the action happens, said as each language
   says it ("Publicar no Instagram", `toolNames.on` in `toolName`), never one of its nouns ("Publicar instagram").

## Addendum 2026-12-08: one bar for everyone, each person choosing its pages

The owner, after a person on another server asked to keep WhatsApp in sight (issue #440): everyone gets the same bar,
and the person may change it.

1. **Modo Dev no longer changes the shell.** `labShape` is every person's, Modo Dev or not
   (`packages/client/src/lib/workspace-shape.ts`); only a server from before the choice, which sends no `chatPrefs`,
   keeps the full sidebar. Modo Dev keeps what is its own: Desenvolvedor in the settings, an agent's full page (the
   lean front follows `showsAdvanced`, `pages/agent/Front.tsx`) and every page in the command menu. The full home's
   widgets row and the renamed "Grupos" part were the full sidebar's alone and are no longer reached.
2. **The rail is the person's.** Which pages stay on the rail and in what order is one more field of the saved
   sidebar view, `SidebarView.rail` (`packages/engine/src/sidebar-items.ts`, at most `SIDEBAR_RAIL_LIMIT`, page ids
   only; `null` is the default; a view sent without it keeps what was saved, so an older app never resets it).
   Início always leads; the rest wait under "…". The rules are `packages/client/src/lib/rail-pages.ts` (`RAIL_PAGES`,
   `RAIL_DEFAULT`, `railSplit`, `withRailPage`, `moveRailPage`); "Personalizar a barra lateral" at the foot of "…"
   opens `components/lab/RailSetup.tsx` ("Sempre" or "Em Mais" per page, the arrows for the order, "Restaurar o
   padrão").
3. **WhatsApp in sight is one rule** (`whatsappShown`, `packages/client/src/lib/whatsapp-shown.ts`): the rail,
   Ferramentas, the full sidebar's places and the phone read it.

## Addendum 2026-12-08: the conversations, cleaner

The owner asked for a cleaner conversations bar and chose, among drawn directions, the one built here
(`apps/web/src/components/lab/LabShell.tsx`, `apps/web/src/lab.css`). Nothing new is read or stored: the same lists,
pins and categories (`SidebarView`), drawn with less.

1. **One line for the workspace.** The switcher, a quiet "+" (a message, a group, an agent, a category) and the
   collapse toggle share the first line. The lime "+" of the addendum of 2026-12-03 (§3) is gone, and so is the list's
   gear: its "Nova categoria" moved into the "+", and its "Equipe" was already a page of the rail.
2. **Tabs as words.** Todas, Não lidas and the person's categories are words on one row, the chosen one in the strong
   tone and heavier, the unread count a plain number. Each word keeps the width its bold self takes (`TabWord`), so
   choosing one never moves the others. The sliding underline of 2026-12-03 (§4, `.lab-side__tab-indicator`) and the
   row's hairline are gone. The strip scrolls sideways with a fade on the side that has more and keeps the chosen tab
   whole in sight. An open category's "…" (Editar, Excluir) stands at the row's end, and a right click on a category's
   tab opens the same.
3. **The search is a glyph.** It ends the tabs' row and opens the field in the tabs' place, the same button turning
   into its "×" so the pointer never moves. A search looks through every conversation, whatever tab was open, with the
   filter by kind inside the field. Esc and "×" close it, clear it and give the focus back to the glyph.
4. **The Doug in a line.** Alone and larger on top of Todas as before, now a row like the others: its name, the time,
   what it last said (its role while it has said nothing) and its count.
5. **The pinned are faces.** On Todas at rest the pinned conversations leave the list and stand as a strip of faces
   under the Doug, five to a row at the default width, in the order of the pins (agents, people, groups), each with its
   unread count on its corner. A face says its name on hover and keyboard focus and keeps the row's menu on a right
   click, the menu key and a held finger, and the arrows, Home and End walk the strip. The cost, accepted: a pinned
   conversation shows no last line and no time there. Wherever a name is being looked for (the search, a filter, Não
   lidas, a category) the pinned are rows again, on top, closed by one hairline. The collapsed bar keeps the same order:
   the Doug, the pinned, the rest.
6. **A row says less.** A face, the name as people write it (`shownName`), the time, one last line and the count at
   that line's end. No role tag beside the name (an agent with nothing said yet shows its role as its line), no pin
   glyph, and a presence dot only on a person who is around: an agent's row shows none. A count that doesn't call the
   person (a group with no mention of them) is a quiet grey.
7. **One edge on each side** (ui-polish 71, geometry rule `sideedge`): the workspace's mark, the first tab's word and
   every face start `--side-in` inside the card, and the glyphs and the times end as far from its other side.

The phone app and the site's own Conversas in a phone's browser (`HomeRoster`) are unchanged: this bar shows on a wide
window, collapsed as a column of faces, and as the desktop app's drawer in a narrow window. Held by
`apps/web/test/lab-side.test.tsx`, `lab-shape.test.tsx`, `lab-glass-css.test.ts` and `qa-polish-css.test.ts`.

## Addendum 2026-12-08: the pinned faces, moved by hand

The owner, on the strip of pinned faces: drag a face from one side to the other to change their places, and the same
down or up. Read as three moves, all in the lab's sidebar on Todas at rest, where the strip is
(`apps/web/src/components/lab/side-drag.ts`, wired in `LabShell.tsx`):

1. **Along the strip, a face takes another place.** The order is the person's own and free across kinds: a person may
   stand before an agent, a group between two agents. For whoever arranges theirs it replaces "in the order of the pins
   (agents, people, groups)" of the addendum above. A strip nobody arranged keeps that order.
2. **Down onto the list, a face leaves the pinned** and is a row again, where who spoke last puts it.
3. **Up onto the strip, a conversation's row is pinned at the place it is let go.** A kind that already holds its five
   (`SIDEBAR_PIN_LIMIT`) says so under the held face and opens no place. With nothing pinned the strip is there with no
   face, out of the layout, and opens for a row held over the top of the list.

The list itself is not arranged by hand: its order is who spoke last. That is the reading of "the same down or up" not
taken.

**What is stored.** One more field of the person's saved view, `SidebarView.pinOrder`: the pinned conversations' keys
(`a:<agent id>`, `p:<user id>`, `c:<channel id>`) in the strip's order, only of what `pins` holds. No migration: it
lives in the JSON the view already was. A pin with no place stands before the placed ones in the kinds' order, which
is the whole order while the list is empty (`pinnedOrder`). The first move gives every pin a place (`movePin`,
`pinAt`), taking one off leaves the others where they are (`unpinKey`), and a pin with no conversation to show keeps
its place though the strip leaves it out (`placeAmong`), all in `packages/client/src/lib/sidebar-view.ts`. The server
keeps each key once and only of what is pinned (`pinOrderOf` in `packages/engine/src/sidebar-items.ts`), and an app
that doesn't send the field (an older phone) keeps the saved order, read against the pins it sent.

**How it moves.** No library, as the house's other drags (`queue-drag.ts`): pointer events, 5 px of slop so a click
stays a click, the mouse and the pen only. The real face follows the pointer, never a copy (an agent's face is a living
canvas a clone would not draw), the others glide to make room, a quiet plate shows where it would land (ui-polish 6c)
and a label under the held face says what letting go there does ("Fixar no topo", "Tirar do topo", or why not). Let
go, the face glides to its place and the page takes over in that frame, so nothing jumps. Esc, a lost window or a
cancelled pointer put everything back, and the release after it is no click. Near the list's top or bottom edge the
list scrolls under a held face. With reduced motion nothing glides.

**Without a mouse.** A finger held on a face opens its menu, and so does the keyboard's menu key. "Mover para a
esquerda", "Mover para a direita" and "Tirar do topo" there are the same moves, the first and the last face having
nowhere to go on their side. A menu the keys opened gives them back to the face it was opened on when it closes, moved
or not, so the next move is the same keys again (`MenuAt`'s `opener`, the fifth argument of `openContextMenu`). The
same now holds wherever the menu key opens a thing's menu and for a button's menu (the sidebar's sections, the roles'
grip, a sheet's tab). A right click names no opener and leaves the page's focus as it is.

The collapsed bar shows the same order. The phone app and the site's Conversas at a phone's width are unchanged, and
their lists don't follow the strip's order yet.

Held by `apps/web/test/side-drag.test.ts` (the hand), `lab-side.test.tsx` (the page, the menu and the keys),
`pinned-drag-css.test.ts` (the stylesheet), `packages/client/test/sidebar-view.test.ts` (the order),
`apps/server/test/sidebar-items.test.ts` (what is saved) and `packages/ui/test/menu-at.test.tsx` (the keys given
back). ui-polish 75 and 76.

## Addendum 2026-12-08: the rail of pages without its pill

The owner, on a screenshot of the rail: smaller and cleaner. Of four drawn options the one chosen keeps what the rail
holds and drops what was drawn around it. This replaces "in a round silver pill" and "in a pill of its own" of Addendum
2026-11-26 and takes `.lab-rail__group` out of the chrome containers of Addendum 2026-12-03.

1. **No pill.** The pages and the foot (usage, settings, notifications, the person) stand straight on the window's
   ground, with no glass, border or shadow around either group. The room between the two tells them apart, never under
   16. The page the person is on keeps its round lit lens, which still slides.
2. **The kit's small sizes.** One column of 32 buttons (`--control-h-sm`) with 18 icons (`--control-icon-md`), 4 apart,
   as far from the window's edge as from the page (12): the strip takes 56 of the window's width where it took 76, and
   the page gets the 20. The column keeps that same 12 inside the page's top and bottom lines, where its first and last
   buttons stand. The owner, on the built rail the same day: against those lines the pages sat too high and the foot too
   low. The first icon starts where the pill's did. The sizes are the rail's own properties (`--rail-btn`,
   `--rail-icon`, `--rail-gap`, `--rail-air` on `.lab-rail`), so the row at the foot of a narrow window's drawer keeps
   the sizes it had (40 and 20, `.lab-rail--inline`) and the loading skeleton draws what the rail will
   (`ShellGhost.tsx`). That row no longer clips itself: the clip cut the focus ring of its first and last buttons.
3. **A touch screen wide enough for the column** keeps the 32 plates and puts them 12 apart, each one's target grown to
   44 around it (`@media (pointer: coarse)`): two targets touch and never overlap.
4. **A window too short for the column scrolls it,** with no thumb, where the old rail cut its foot off: the
   notifications and the person's menu are always reached. A person who keeps every page on the rail (the addendum
   above) meets it on a laptop: the 17 pages, "…" and the foot take 862 of height now, and took 1120 with nothing of
   the foot in reach. The rail's box is as tall as the page and reaches into the shell's gap beside it, the room around
   the column being its padding, so its clip never cuts a focus ring or the lens's shadow.
5. **Doug Wallet's balance** is the coin over the number, the column being one button wide, and as wide as its number
   needs (up to 8 past the column on each side). In the drawer's row it stays on one line.
6. **The count on the bell** is a quiet grey plate held to the bell's corner, ringed off the icon in the ground's
   colour. On the kit's own plate, see-through in the glass, it was a number across the bell's lines. In the drawer's
   row it stays the sidebar's lime pill, as every count in a sidebar.

`apps/web/test/lab-rail-css.test.ts` holds the numbers.

## Addendum 2026-12-09: the team's sectors in the conversations

A self-hosted team of 16 agents in 4 sectors (issue #486) lost the sectors that closed when the bar became one for
everyone (the addendum of 2026-12-08 above): the lab's list had only the person's categories, a second list that
diverged from the sectors and that a new agent never joined by itself. The owner chose, among four drawn options, the
one where both ways stand at once.

1. **A sector is a tab.** After Todas and Não lidas, each sector (an agent group, ADR 0083) the person sees an agent
   of is a tab with its mark: its agents alone, newest first, its pinned on top, no Doug. The person's categories
   follow. A sector is the workspace's, the same for everyone: an agent put in it is in its tab at once, filed by
   nobody twice. Pure rules in `packages/client/src/lib/lab-list.ts` (`sectorTab`, `sectorFolders`, `sectorsWith`).
2. **Todas stands in the sectors.** Under the Doug and the pinned, each sector is a part that closes (its chevron,
   mark, name and how many), then every other conversation in one more part, "Outras conversas" (`bySector`). A team of
   more than 12 agents starts with its sectors closed, as the full sidebar's did. Closed, a part keeps the conversation
   open now in sight and its head says who of it works and how much is unread in it. Each part's state is the person's
   in this browser, shared with the full sidebar (`useSidebarSections`, `group:<id>`). The right click and the menu key
   on a part or a sector's tab close or open every part, and take who manages agents to the sectors (Equipe ›
   Setores). With no sector the list stays one list.
3. **Later, not here.** A sector holding groups and WhatsApp conversations too (the issue's fourth point) needs the
   server to keep more than agents in a group: its own change, with its own addendum.

4. **On the phone.** The same chips (each with its mark) and parts on Conversas, from the same rules
   (`apps/mobile/src/features/chats/sectors.ts`); a part's state is remembered on the phone (`STORED.sectorParts`, the
   web's `group:<id>`, `+group:<id>` and `lab:rest`). The long press on a sector's chip or part offers Recolher todos,
   Expandir todos and, for who manages agents, Editar setores (that sector's screen, or Equipe from "Outras
   conversas"). The phone's group of unread conversations on top of Todas gives way to the parts while there are
   sectors: each conversation stays in its one place, and a closed part says on its head how many messages wait in it
   and who of it works. With no sector, the unread group stays as it was. The pinned rows keep the order the person
   gave the strip of faces on the web (`SidebarView.pinOrder`), and move one place up or down from a pinned row's long
   press.

`packages/client/test/lab-sectors.test.ts`, `apps/web/test/lab-sectors.test.tsx` and
`apps/mobile/test/features/lab-sectors.test.ts` hold it.

## Addendum 2026-12-09: one agent settings panel, no second tabbed screen

An agent's profile and its settings in simple mode (`!showsAdvanced(org)`) become one two-level panel (list → single focused section with a back button to the agent) instead of jumping from `LabProfile` to a second tabbed `AgentPage` with horizontal sub-navigation.

1. **One list, complete and without duplicates.** `LabProfile` includes `Orçamento` in `Cérebro`, separates active memories from pending proposals (`Chip tone="waiting"`) in `Memória`, shows active failure count in `Ver execuções`, includes `Grupos` in `Regras`, exposes inline identity editing (`Editar nome e função`) from the header, and folds technical settings (`Quem pode editar`, `Computador`, `Acompanhar sozinho`, `Trabalho que ninguém pediu`, `Nos seus outros workspaces`, `Imagens e vídeos`, `Template do Marketplace`, `Arquivar ou apagar`) under one collapsible `Avançado` drawer instead of `"Todos os ajustes"`. The `⋯` menu drops items already shown in the list (`Ver memória`, `Ver execuções`, `Ajustes`, `Publicar no Marketplace`).
2. **Level 2 renders only the opened section.** Opening any row (or legacy `?tab=…` / `?sec=…`) in `!showsAdvanced(org)` renders a single back-button header (`< Nome`) and the focused view (`SettingsTab onlySection` without `.agp-subnav`, or the matching tab view) with the same `SaveBar` and unsaved-changes guard. Legacy `?tab=settings` without `sec` and `?tab=advanced` resolve to the unified root list.
3. **Modo Dev stays intact.** With `showsAdvanced(org)` on, `AgentFront` and the tabbed `AgentPage` remain unchanged.
