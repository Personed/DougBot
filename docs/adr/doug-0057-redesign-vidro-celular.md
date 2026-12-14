# doug-0057: The glass redesign on the phone

Status: accepted. This instance's own. 2026-11-21. The phone side of the redesign the owner approved on 2026-11-21
(the web's is its own record, on its branch). Builds on doug-0045 (simple mode, now Modo Dev), doug-0035 (phone calls),
doug-0037, 0038, 0039, 0040, 0044 and 0046 (all kept, with a new look).

## Context

The owner asked for an app "10x simpler" that still shows every tool, looks premium (frosted glass with a bright rim,
silver and the brand's lime, Manrope and Inter) and stays "leve e fluido, indiferente de plataforma". The mockups use
`backdrop-filter` on every card. On the phone a blur per row, or a box shadow per row, is an offscreen layer redrawn on
every frame: builds 20 to 25 stalled the GPU with three inset shadows on Início's list (`surfaces.ts`).

## Decision

1. **Five places, our own bar.** The system tab bar (NativeTabs) gives way to `expo-router/js-tabs` with our
   `FloatingTabBar`: Conversas, Portal, Decisões, Revisão, Ferramentas, exactly, then a "+" that opens the Create panel
   (addendum of 2026-11-24 in docs/adr/doug-0060-animations.md). A dot where something waits. Routes keep
   their names (`/activity` is Decisões, `/reviews` Revisão), Ferramentas is new (`/tools`), the old Ajustes tab stays
   reachable by address (`href: null`). Portal shows only where the approval portal is this workspace's, as before.
2. **The top of every place** (`features/shell/TabScreen.tsx`): the official logo (`DougLogo`, the peek icon drawn by
   `iconSvg`), "TALOS", "+" (new) and the person's face, which opens Settings as a sheet (`/settings-sheet`); under it
   the small title and the small search field. Doug's face everywhere is that logo (`AgentAvatar`).
3. **Real blur on four fixed layers only:** the tab bar, the top bar (fading in as the list passes under it; in a
   conversation the header's whole height is that glass, so a message under the back button reads frosted, never as
   words), the composer and sheets. iOS only; Android and Reduce Transparency get an opaque tint. Every card, row, chip and button
   is static glass (`ui/glass-look.ts`, `GlassCard`): a gradient fill and a rim drawn as one border color per side,
   two native views, never a box shadow. The only shadow is the one lifted card or list while dragging.
4. **Settings in five sections and Modo Dev.** The sheet and Configurações hold the same Sua conta, Geral (Empresa),
   Pessoas e agentes, Apps conectados and IA e plano, in both modes. Modo Dev is doug-0045's `advanced` choice
   (`chatPrefs.advanced`, `showsAdvanced`): no new storage, its switch at the foot of Geral (in Sua conta only for who
   can't open Geral). On, "Desenvolvedor" appears and opens the technical sections, and an agent's page shows the rest
   of itself (its tasks, settings, month, who it answers to); off, the page is the mock's alone.
5. **Home widgets** (`features/home/*`): a row that pages two at a time (native snapping, page dots driven on the UI
   thread), hold to edit (jiggle, "−", drag to reorder with Gesture Handler, "+ Widget", "Pronto"). The ids are the
   web's `HOME_WIDGETS`, kept in `chatPrefs.homeWidgets`; a server that doesn't keep that key yet leaves the phone's own
   copy per workspace (`STORED.homeWidgets`) in charge. Each widget reads only its own data and only while it is on
   the row; until it has, its figure is "—", never a 0. Agenda is the workspace's own calendar (`GET …/calendar`, the
   web's), read once for its widget, its Ferramentas tile ("2 hoje") and its screen (today and the next days).
6. **The web's routes, through the web's own client.** Sessions (doug-0056-conversation-sessions) and a person's call
   request (doug-0055) are called through `@talos/client`'s shared `api.sessions` and `api.phoneCalls` and the
   `conversation/` hooks, the same files as the web's (merged as they are): `GET`/`POST …/channels/{id}/sessions`,
   `POST …/sessions/{id}/reopen`; `GET …/phone-calls/ready`, `POST …/phone-calls` (`{ target, to, name, about,
   channelId }` → `{ call, channelId, messageId }`), `GET …/phone-calls/{id}`, `GET`/`PUT /account/phone`. Only a server
   from before them (404 or 405 on those routes) gets the phone's older way: for sessions a per-conversation boundary on
   the phone, which says plainly that only the screen starts over; for a call the same request as a message to Doug,
   who places it with `phone_call` after the person's approval. Any other failure is said as a failure, with a retry.
7. **Presence outside the face.** A person's or an agent's dot sits outside the tile's corner (its center on the
   corner, ringed in the surface's color), small, never over the eyes; on the Doug's logo, whose head fills its
   bottom right, the corner above. A conversation's header draws no dot (its line under the name says it), only the
   lime ring of an agent at work.
8. **Links that open apps.** Every link tap goes through one helper (`src/lib/open-link.ts`; its rules, pure and
   tested, in `src/lib/link-routes.ts`). A site with its own app (`APP_LINK_SITES`: Instagram, TikTok, YouTube,
   LinkedIn, WhatsApp, Spotify, X, Waze, Apple Maps, Google Docs, Sheets, Slides and Drive, Notion, Figma, Facebook,
   Threads, Pinterest) goes to the system, whose universal link or app link hands it to the installed app, else to
   Safari or Chrome. Google Maps on an iPhone opens in the Google Maps app when it is installed (`comgooglemaps://`,
   declared in `LSApplicationQueriesSchemes`), else as the same place in Apple Maps (`?q=`, `?ll=`, `?daddr=`; a short
   link is followed first); on Android the system's Maps app takes it. A WhatsApp group's invitation
   (`chat.whatsapp.com`) opens in WhatsApp, and Maps is Google's in any country (`maps.google.com.br`,
   `google.de/maps`). Any other page stays in the in-app browser; our own website's pages and sign-ins keep their own
   ways. The pages the app shows inside itself hand their links over too: a link tapped in a PDF opens outside it, and
   one tapped in a live block only when it is a real tap on a link (a block's script can't send anything out by
   itself). A test reads the source for any other opener.
9. **A card carried to another week.** The schedule's lists are weeks (a week per list, as the owner drew it), so a
   card carried to a list whose posts fall within one week goes out on the same weekday of that week, at the same time
   (`weekMoveOf` in `features/portal/model.ts`): the lifted card says so while it is over that list
   ("5 dez → 12 dez"), the move picker says it under the list's name, and the drop saves the date with the move
   (`PortalMove.date`). A list with no dated post or longer than a week, a date in words, and a card sent to the
   portal, finished or a material keep their date. A held list leaves a whole slot of the row behind it (`.lghost`),
   and the trash shows only once the list comes down into the board's lower half: a list carried along the row has
   nothing under it.
10. **Portal where the workspace has none.** The server keeps its approval portal for one workspace (ADR 9001 §18),
    and the one check is `portalHere` in `@talos/client/lib/sidebar-items`, read by the web and the phone alike (the
    owner's decision of 2026-11-21). Where it is false the Portal tab stays in the bar, with no dot, and opens
    "Em breve": its small title, one glass card with the Doug, one line of what it will be and the "Em breve" pill,
    with no data, search or button (`PortalSoon`). What only the portal fills doesn't show: Alterações and Portal
    among the widgets, so the default row closes up and Time agora takes Alterações' place beside Decisões, and
    "Pronto para agendar" and its count in Decisões. The phone draws no client change section in Decisões and no
    portal link in a client's header, so there is nothing else to hide.
11. **Nothing deleted.** Início's tool row and "Mais", the Doug card, the glance cards and "waiting on you" became
    Ferramentas, Fixado, the widgets and Decisões. Every tool the old sheet and Ajustes tab reached is a tile.

## Consequences

- iOS 26's system tab bar (Liquid Glass, minimize on scroll, bottom accessory) is gone; the work-along strip sits over
  our bar on every phone.
- The look can't be checked here (no simulator or emulator on the build server): the shapes, sizes and rules are unit
  tested, and the real-device pass is listed in the pull request.

## Addendum 2026-11-22: a card carried to another week, on the web too

Item 9's rule is now one helper for both apps, `weekMoveOf` in `packages/client/src/lib/portal-week.ts`, and the web's
Cronograma follows it (`moveTo` in `apps/web/src/components/portal/PlanBoard.tsx`: a drag, the arrows or the card's
"Mover para"), saving the date with the move through the phone's route (`useMovePortalCard`, `PortalMove.date`).

- The day of the week and the time stay; only the week changes. Inside its own list a card keeps its date.
- A card with no date yet takes that week's first working day, Monday (the owner's call of 2026-11-22; before it the
  phone left such a card undated).
- A card sent to the portal (which the client approves or schedules there), finished, or a material keeps its date, as
  on the phone, so nothing there asks to confirm.
- The web says it in a short toast, "Data movida para 24/11 · Desfazer"; Desfazer puts back the list, the order and the
  date the card had (none, for one that had none: `PortalMove.date` null clears it).

## Addendum 2026-11-22 (second): a schedule list holds its own week

The week a card is carried into was read from the dates of the cards in the list. One card already with the client,
whose date the portal keeps, then stretched the list past a week, and every later move into it changed nothing. So a
schedule list now holds its own week: `PortalList.week`, its first and last day, seven days at most.

- **Where it lives.** `portal_lists.starts_on`/`ends_on` (`EXTRA_COLUMNS`), the contract's `week` on a list,
  `createList`'s `week`, and `setListWeek` behind `PATCH …/portal/lists/{id}`. The bridge sends it as `semana`
  (`inicio`, `fim`); a portal that doesn't know it says no week.
- **Who sets it.** "Nova lista" asks for it (optional), and a list's menu has "Semana da lista". A list made before
  weeks existed takes it once, from the days of all its posts, the ones already with the client included (their day
  is the one the client has: the portal's scheduled day, else the card's own): the span they cover when it fits in
  seven days, else the seven days that hold the most of them (`weekOfDays`, the earliest on a tie). Counting only the
  posts not yet sent gave narrow weeks that marked the sent ones "fora da semana" on the first day. It runs on the
  workers' tick after boot, never in the boot path, reads only days that exist (`realDay`), and marks each list it
  reads (`week_backfilled`), so a week a person cleared, or a list made without one, stays so
  (`backfillListWeeks` in `packages/engine/src/portal-list-weeks.ts`). From then on the week is the list's, never its
  cards'.
- **What reads it.** Only the week decides (`weekMoveFor` in `packages/client/src/lib/portal-week.ts`, both apps):
  - a card keeps its weekday and time in that week, or takes the week's nearest day when the week has no such weekday;
  - a card with no date takes the list's own first working day (Monday to Friday) within the week, never a calendar
    Monday outside it;
  - the list's head says the week's range.
- **A card already with the client keeps its date, and says so.** The toast reads "Já está com o cliente: a data
  continua 10/12 · Desfazer" (a colon: the apps' words take no em dash), and a card whose date falls outside its list's
  week shows "fora da semana" (`outsideWeek`). The same toast and mark on the phone.

## Addendum 2026-11-26: the system's tab bar again

Rule 1 (our own floating bar) and the tab bar's blur in rule 3 are replaced by docs/adr/doug-0070-native-chrome.md: the
five places, their order and routes stay, in the system's tab bar (`NativeTabs`), with count badges instead of dots.
