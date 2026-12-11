# doug-0060: Animations with the Doug (launch, pull to refresh, faces, small motions)

Status: accepted (2026-11-21) · Builds on doug-0010 (the app icons), doug-0056 (the phone's glass redesign) and
doug-0055 (the web's)

## Context

The owner asked for motion that makes the apps feel premium and easier to read: the logo animating when the app
opens, a little Doug in pull to refresh, and small purposeful motions elsewhere. The redesign's rules hold: brand
colors only, performance is a hard requirement (UI-thread animations, transform and opacity only on the web, 60 fps on
a mid Android) and Reduce Motion / `prefers-reduced-motion` turns everything into a fade or nothing.

## Decision

1. **One face, numbers shared.** The Doug's eyes are the identity's (`olhosDoDoug`): two white pills whose shape says
   the face. `packages/ui/src/motion/doug-face.ts` models each eye as one stroked quadratic curve with round caps (a
   pill is a short straight stroke as wide as the pill, a smile a thin bent one, closed a flat one), with faces `idle`,
   `lookLeft`, `lookRight`, `happy`, `thinking`, `sleeping`, `surprised`, `wink`, a blink as a squash about the eye's
   middle, and face changes made behind a squash (the eye closes, the shape swaps, it opens) so nothing morphs through
   an odd shape. The still drawing comes from the drawers: `iconParts` (`doug-icons.js`) splits the official logo into
   its ground and its head without eyes, and the drawer's new `olhar: "sem-olhos"` draws the head alone without eyes.
   Both additions are opt-in; every icon the drawers already made is byte-identical.
2. **Phone: `DougFace`** (`apps/mobile/src/ui/motion/DougFace.tsx`): the still art as `SvgXml` (rasterized once), the
   eyes in a small Skia canvas whose paths, widths and squash are Reanimated values: every change runs on the UI
   thread, never a render. Idle blinks are scheduled by a timer (seconds apart) and played on the UI thread, so a
   resting face redraws nothing between blinks; it pauses off screen (`LivePause`). Doug's avatar (`AgentAvatar`) is a
   `DougFace` from 32 points up (thinking while he works); smaller (a message's 24) he stays the still logo, so a
   scrolling chat never holds a Skia canvas per row.
3. **Web: `DougFace`** (`packages/ui/src/components/DougFace.tsx`, `styles/motion.css`): the still art as images
   (generated into `motion/doug-face-art.gen.ts` by `scripts/doug-face-art.ts`), the eyes as inline SVG, blinks and
   loops as CSS on transform only.
4. **Launch** (`motion/launch.ts`, `features/launch/LaunchSplash.tsx`): the native launch image is now the green glass
   tile, empty and small (`splash-icon.png`, written by `scripts/brand-assets.ts` at `NATIVE_TILE_SCALE` of the full
   tile), so the first frame is the image. The tile pops up to its size on a spring (about 6% past it) with a soft
   lime glow; then the Doug rises into it from below until his head fills it, peeking (the official logo), blinks and
   settles. As soon as the app is ready the tile flies into the header's small logo while the stage fades into the
   home, his eyes smiling on the way; a Doug still rising finishes in the flight. Ready by the intro's end it is 0.9 s;
   ready at once, only the 0.36 s flight: **nothing waits for the intro** (the old 0.9 s minimum is gone). One UI-thread
   clock, stopped while he only idles. Without a header to land in (signed out) the tile lifts and fades. Reduced
   motion: the tile stays the image's size and the Doug fades into it. The web's boot screen (`index.html`, only shown
   when loading is slow) is the web redesign's own lighter opening (docs/adr/doug-0055-redesign-vidro.md): this
   decision leaves it to that one, so the two never draw it twice.
5. **Pull to refresh** (`motion/pull.ts`, `ui/motion/PullDoug.tsx`, wired once in `TabScreen`, so Conversas, Portal,
   Decisões and Revisão get it with no screen change): his head rides on the list's top edge and comes out from behind
   it through a soft alpha fade (`PULL_FADE`, all of him above the band, nothing at the edge): there is never a hard
   cut. He comes out only as far as the gap has room (`pullHeadTop`), so he never goes up under the top bar, and at the
   held gap he sits centered with room above and below, eyes clear of the fade. His eyes widen and look up as the pull
   goes; past the threshold he is surprised and hops when the refresh catches (the light tap there is
   `usePullRefresh`'s); reloading he looks left and right and bobs; done, he smiles and sinks back behind the edge while
   the list stays open 480 ms more for it. One Skia canvas: his eyeless head drawn once from the identity's SVG (as the
   Live Activity's faces are), the shared eyes over it, the fade as a gradient mask. iOS only: the wheel goes clear.
   Android's list doesn't overscroll, so its system wheel stays, tinted lime.
6. **Small motions** (`motion/micro.ts`): the tab bar's one glass pill slides between tabs on a spring and the chosen
   glyph pops; a glass card inside a `PressScale` brightens its rim while pressed (`PressDepth` context, no call-site
   change); the send button pops where it is after a send (1 → 1.12 → 1 in about 220 ms, the arrow never moves) with a soft lime glow that swells and fades, then gives way as before (Reduce Motion: the glow's fade alone); new messages rise
   10 points over 220 ms (only ones that arrive); the approve check draws itself, with a little lime confetti only on
   sensitive approvals (merge, deploy, rollback, release, publish, payment, read from the tool's name); a success toast
   nods; skeletons get one silver sheen crossing the whole list; the home widgets' jiggle swings on a sine; empty states
   show the Doug's face (asleep on Decisões' "Nada esperando você", the default agent of `EmptyState` is the Doug).

## Consequences

- No new dependency: Skia, Reanimated and Gesture Handler were already in the app; the web art adds about 1.7 KB gzip.
- The native launch image changed: it shows in a new native build. A JS-only update over an old build would show the
  old image for its first frame.
- Previews of every animation, rendered frame by frame from these functions over the approved mock screens, are made
  by `render-previews.ts` in the redesign mocks' `animacoes/` folder.

## Addendum 2026-11-24: the tab bar's light and its "+"

The phone's tab bar takes two motions from a bottom-navigation study the owner chose:

- **The light.** The chosen tab is no longer a sliding glass pill but a short line on the bar's top edge with a soft
  round glow around it, a radial gradient with no edge that spills a little over the bar's top (`TAB_LIGHT`, `tabLightCenter` in `motion/micro.ts`, drawn by `ui/motion/TabLight.tsx`). Its two
  ends ride two springs, the front one quick and the back one slow, so it stretches toward the tab it goes to and
  gathers there; transform only. The chosen glyph rises 7 points and its word fades in under it: only the chosen tab
  shows its word, the others are glyphs (each keeps its name for screen readers). Reduced motion: the light fades
  across and the word fades.
- **The "+".** After the five places, past a thin rule, a 48 round iridescent "+" (the bar's main action, 8 from its
  edge). A tap grows the bar itself up into the Create panel (`CREATE_SPRING`), the corners going from the bar's half
  height to 28, the screen dimmed behind it; the "+" turns into an "×" and its colors a half turn, the tabs fade, and
  the title and tiles come in one after the other (`createTileIn`, `CREATE_STAGGER`, `CREATE_RISE`). The tiles are a
  conversation (opening "New", which still holds everything to start) and up to three of task, routine, channel and
  agent this person may start, with "New"'s own words and colors (`useCreatePanel` in `features/new/useCreateTiles.ts`).
  A tap outside, the "×", Android's back or a tile puts it away. "New" left the top bar, since the bar's "+" replaces it.

## Addendum 2026-11-26: no tab pill

The tab bar is the system's again (docs/adr/doug-0070-native-chrome.md), so item 6's sliding pill and glyph pop are
gone with it, and `tabPillX`/`TAB_PILL_SPRING` with them; so are the 2026-11-24 addendum's light and "+"
(`TAB_LIGHT`, `tabLightCenter`, `CREATE_SPRING`, `createTileIn`, the Create panel): "New" starts things again. The
other small motions stay.

## Addendum 2026-11-28: the Doug's logo through the screens before the app

The screens before the app (the launch, Entrar and its steps, the server, the camera, the confirmation of a read
code, the camera's permission, "Entrando…") were each a screen of their own, with their own sky and agent, so every
step was a cut. The owner asked for the flow of the lab build's phone app, where one brand element carries through
the sign-in, but drawn from the Doug's own identity, not the lab's full-screen color block. These screens now share
**the Doug's logo** (the lime glass tile, the Doug peeking from its corner, his eyes alive, a soft lime light around
it) as one element: every screen asks the stage for a place instead of drawing its own top, over the app's own
background.

- **Places.** The middle of the screen (where the launch leaves the tile), a header room down to an edge, or out of
  the camera's way (it rises and fades). Every change is one move: 560 ms on an ease in and out. Who the stage listens
  to is one rule (`createStageStore` in `ui/stage/stage-logic.ts`): the highest priority (the launch over a loader
  over a screen), the latest among equals; with nobody asking it keeps the last place for 220 ms, so a screen leaving
  as the next arrives never flashes.
- **A header room takes the room the answer leaves** (`headerBottom`): the answer sits at the screen's bottom, the room
  no taller than 40% of the page and no shorter than the status bar and 116 points. The logo is centered in that room, its
  side a share of it from the launch's tile (93.75) down to 52 with the keyboard up (`logoFrame`). The page under it
  keeps an empty view as tall as the room at every frame (`useStageSpacer`), so the answer rides right under the
  logo; it scrolls with its page.
- **His face** is the logo's own (`DougFace`): the screens' agent faces map to it (`stageMood`): asking the server is
  thinking, a wrong password surprised, a hidden password closed, a success happy; with the keyboard up he looks down
  at the field.
- **The launch hands over in place.** Signed out, the launch's tile stays where it is (the same logo, the same place)
  while the launch fades off it, and the logo then rises into the first screen. Signed in, the tile still flies into
  the header's logo.
- **The camera.** The logo rises and fades as the camera opens; a read code veils the camera with the app's
  background and brings the logo back to the middle, smiling over the server's address and "Conferindo o
  servidor…"; the confirmation's screen lifts it into its place. The read's glass card is gone.
- **"Entrando…"** is the logo in the middle, smiling, the workspace's name under it and the team arriving at the
  bottom, fading into the conversations.
- Every screen that asks draws its own logo (`StageBlock`), all of them drawing one state on the UI thread, so it
  works the same inside the root's overlays and the navigator. The screens before the app fade into each other in
  220 ms instead of the platform's push, so the logo never slides sideways with a screen. Screens with another agent
  or a team on the edge (the first run's right hand, an invitation's team) keep their sky.
- Reduced motion: no moves; the logo takes its place at once, captions and screens fade.

## Addendum 2026-11-29: the Doug walks into his tile, and the workspace switch says so

The owner asked for the switch between workspaces to say "Switching workspace" while it loads, and for better
openings. Chosen over prototypes made from the identity's own art:

- **The opening** (`packages/ui/src/motion/doug-walk.ts`, pure functions of the time in the tile's own units): the
  tile pops; the old logo (his head upright, the app icon's front pose) walks in from the left in small rocking hops,
  crouches, jumps into the tile, lands with a squash and smiling eyes, then comes closer and turns into the official
  logo (the peek pose). Outside the tile he is the green glass head; the part of him over the tile is black (a clip by
  the tile, not a timed fade: the owner found a timed change slow). In the animated logo he is `BLEED` (14%) bigger
  than the still icon so the tile always crops him, and no motion lifts him past that (a lime strip showed under him
  when an easing overshot; `packages/ui/test/doug-walk.test.ts` holds it). Waiting, he looks around, blinks and hops a
  little.
- **The switch** loops: back to his whole self, a hop out to the right and a walk off, the tile turning like a door,
  a walk in from the left, a hop in, closer again; with "Switching workspace…" and "Opening <name>".
- **Nothing waits for it** (§4 still holds): when the host is ready he flies into his place (`WALK.fly`) and the tile
  lifts and fades (`WALK.exit`). Reduced motion: the logo fades in and out.
- **Drawing** (`stage/doug-stage.ts`): one framework-free SVG renderer, mounted by the web's `DougStage`
  (`packages/ui`) and by the desktop's cover, so both play the same frames. The web's boot screen and the switch's
  curtain are `apps/web/src/components/DougScreens.tsx` (`BootSplash`, `WorkspaceSwitch`): the curtain starts on any
  move from one workspace to another, stays at least 1.1 s, and goes on in a page that loaded for a switch (another
  account: `lib/workspace-switch.ts`, a note in `sessionStore` that `index.html` reads too). The desktop's cover plays
  the opening, and the switch when the site said one loads (`this_mac` `coverNote`, `cover::note`; its way out is then
  `FADE_LONG`, the flight and the lift).
- The phone's launch (§4) keeps its own timeline for now; moving it to `doug-walk` is the next step.

## Addendum 2026-11-30: the Doug in more places

The owner approved eight small scenes from prototypes, all in `packages/ui/src/motion/doug-scenes.ts` (pure functions
of the time, held by `packages/ui/test/doug-scenes.test.ts`) and drawn by `components/DougScenes.tsx` with the one head
renderer `createDougHead` (`stage/doug-stage.ts`): green glass outside a tile, black in one, the logo's bigger
cropped self in a tile, transform and opacity only, one still frame with reduced motion.

- **No connection** (`DougNap`, the web's `ErrorScreen` when the server doesn't answer): asleep in his dimmed tile with
  lime "z"s; when the health check answers he wakes surprised, hops (within the bleed) and smiles, "Connected again",
  and the page loads again `BACK_SHOWN_MS` later (`useServerBack`'s `onBack`). The desktop's cover shows the "z"s
  while its server can't be reached (`data-asleep`, CSS only).
- **An empty place** (`DougPeek`, `EmptyState` with the Doug as its agent): his head over a ledge, asleep, rising a
  little to follow the pointer while it moves. Another agent's look keeps its sticker.
- **The Doug at work** (`DougWalker`): in his live row before any word arrives, a little Doug walking.
- **A page not found** (`DougLost`, the root's `NotFound`): he walks in, looks both ways, a "?", walks off, again later.
- **A workspace made** (`DougReady`, over the workspace the onboarding opens: `showWorkspaceReady`): he rises into his
  tile, the tile turns into the workspace's logo (or initial), lime confetti, "<name> is ready".
- **A task done on a board** (`DougCheer`, a board card whose `done` turns true, here or live): he rises from the
  card's bottom edge in its corner, smiles and sinks back.
- **Signing out** (`DougBye`, `useSignOut`): the opening backwards over the app, "See you soon"; the sign-in opens
  under it at once (nothing waits for him).
- **A new version** (`DougSide`, the update card): he rises over the card's top edge, surprised, then looks at Reload.

The moments over the whole app (a workspace made, signing out) are `apps/web/src/lib/doug-moments.ts`, drawn by
`DougMoments` beside the switch's curtain at the root.

### Second batch (same day)

Approved from prototypes after the first: the run that failed was left out.

- **The opening lands on the sidebar's logo** (`Landing`, `LAND_MS` in `doug-walk.ts`; `DougStage`'s `landOn`): the
  routes' pending screen only holds the opening (`BootSplash`), played by one curtain at the root (`BootCurtain`), so
  when the page is ready the tile flies onto `.sidebar__assina .ac-logo__mark` and shrinks to it whole while the ground
  thins; with no sidebar it lifts and fades as before.
- **The theme turning** (`DougTheme`, `themeFrame`; `theme.tsx` on the person's own choice): a floating tile turns from
  the day's green glass to the night's ground (`DOUG_NIGHT_URI`, the app icons' night stage), his eyes shut at the
  switch. It leaves the page usable (`MomentFloat`).
- **An approval** (`DougApprove`, `approveFrame`; `RequestCard`'s `peek` from `ApprovalAsk`): on a card that was
  waiting when it showed, he peeks over its top edge looking at its buttons; approved he smiles and hops, with lime
  confetti only for a sensitive action (`importantApproval`, `micro.ts`); then he sinks back.
- **An app connected** (`DougPlug`, `plugFrame`; `ConnectedDone`'s `logo`): he pulls a lime cable into the app's
  official tile, which lights as it plugs in.
- **An agent made** (`DougCarry`, `carryFrame`; `showAgentMade` from both ways of making one): he carries its avatar
  in its color over his head and sets it down, "<name> joined the team", floating over the page.
- **A search with no result** (`DougSearch`, `searchFrame`; Busca and its panel): he looks around with a lime lens and
  shrugs.
- **A file dragged over the Drive** (`DougPeek alert`): he peeks over a ledge, surprised, his eyes on the file
  (`dragover`). The catch after the drop was left out: the drop area goes the moment the file lands.
- **Away** (`SidebarMark` in `Sidebar.tsx`, `DougNap` with `awake`): the sidebar signature's Doug sleeps with "z"s
  while the person is away and wakes when they're back, then the still logo again (no clock while nothing happens).
  The person's own photo is never the Doug, so his is the sidebar's.
- **A message sent** (`Composer`'s `data-sent`, `motion.css`): the send button pops where it is with a soft lime glow.
- **"Go to…"** (`DougSeek` in `CommandPalette`, where the magnifier was): his eyes follow what is typed, then the row
  chosen with the arrows.
- **The phone's opening plays to the end** (`LaunchSplash`, `SHOWN_MS`): an app ready at once still shows the walk until
  he is the logo with the name under it, then hands over. Handing over to the stage's logo in the same place, he
  dissolves with the stage, never two logos at once.
- **The first question on a new phone** (`WhereBrand` and `WhereChoice` in `apps/mobile/src/features/auth`): the stage's
  logo big (a header room may ask for `big`: up to `LOGO_BIG`, drawn at that side and scaled, lower in its room), the
  name as the signature writes it and what TALOS is in one line, then the question; the Doug's server as one featured
  card in the identity's black glass with the lime's light and its three reasons, one's own server as a quiet row.

## Addendum 2026-12-05: the phone offers one's own server, and only signs in on TALOS's

The launch is self-hosted: TALOS is installed on a server of one's own, free, or set up for a company by the TALOS
team, and sign-up on TALOS's own server is by invitation. A self-hosted test showed the phone's first question
recommending that server ("ready now, nothing to install") and leading to "to sign in or create your account", where a
person with no invitation could do neither. This replaces the 2026-11-30 bullet on the first question.

- **The first question** offers one way: one's own server, by the QR code its computer shows or by its address, with a
  line on how to install one. A quiet "I already have an account on talos.app" signs in there.
- **On TALOS's own server** (`cloud`, as the server says) the apps only sign in. The e-mail's line says so, and an
  address with no account reads why (by invitation, as the server's sign-up says) with the way to one's own server and
  how to install it. Invitations keep their screens, and an early-access link still opens a sign-up (not on iOS).
- **The sign-in's Change** goes to one's own server on the phone. On the web it opens a sheet with the server's address
  alone, with the same quiet line to TALOS's sign-in elsewhere. Neither recommends TALOS's server nor shows a plan.
- **Add workspace** on the phone offers a new one on TALOS only to who is signed in there.
- **The desktop app's first screen** (`FirstRun.tsx`'s `Choose`) offers the same two ways: "My server" (its address)
  and "Install my own, free" (this computer, where the build carries the server, with the always-on computer's
  one-command install as the line under its button; that install alone where it doesn't). TALOS's server is no
  longer a choice nor recommended: a quiet "I already have an account on talos.app" at the foot signs in there, and
  when adding a workspace with TALOS already signed in here, that line makes a new workspace there instead.

## Addendum 2026-12-06: two doors of one size, every time

A person with an account on their own server opened the app, which went straight to the e-mail on TALOS Cloud (the
app's default server), and signed in with Google there. The Cloud makes no accounts, Better Auth refused, and the app
said only "the sign-in didn't finish": the refusal's reason never reached it, since the Expo plugin keeps nothing of
the link back but its cookie. People who find the app in a store have neither a server nor an invitation. This
replaces the 2026-12-05 bullet on the first question.

- **Every sign-in starts on the question**, not only a new phone's: two doors as large as each other, one's own server
  first (its QR code or its address, or "Continue on <host>" when the phone already points at one) and TALOS Cloud,
  which says it is by invitation only. Under both, for who has neither, how to install one's own, free. The e-mail
  comes first only when something already says where to go: an invitation, an e-mail that came along, a code just
  read, or a door just chosen (the server's change remounts the screens, `leavingServer`/`movedServer`).
- **The e-mail says where it goes** over its question (`ServerTag`: TALOS Cloud or the host), and its foot's "Change
  server" goes back to the two doors.
- **A sign-in refused at the provider's return says why.** The phone's one-time code (ADR 0035, addendum 2026-11-11)
  also stands for a refusal: the callback stores Better Auth's code with the app's challenge, `/phone/redeem` gives it
  back to the verifier that matches, and the app shows the refusal as the e-mail's own lookup does (on the Cloud, the
  screen that says sign-up is by invitation and points to one's own server).

## Addendum 2026-12-07: the QR code first

The owner's review of the first question, against how other agent apps open: a person reaches their own server before
any e-mail or Google button, and the store's curious downloads find a computer's code to read rather than a sign-in to
try. TALOS Cloud stays for who was invited there and the companies the TALOS team set up (the launch sells the
installation, not accounts). This replaces the 2026-12-06 bullet's "two doors as large as each other".

- **The first question's main button reads the QR code** a computer shows (or "Continue on <host>" when the phone
  already points at one's own server, with "Another server" under it). No e-mail field and no Google button on it.
- **TALOS Cloud is the quieter answer under it**: its button in the plate look, and one line on who it is for.
- **"Where's the QR code?"** opens, in place, where the computer shows the code, the address for who has none to read,
  and how to install one's own, free. The rest of the 2026-12-06 addendum holds: the e-mail says where it goes, and its
  foot goes back to the question.
- **The Cloud's e-mail step warns first**: before anything is typed, one line in a glass card says an e-mail works there
  only for a company the TALOS team set up or for someone invited there. An invitation's sign-in, which already has
  its place, shows no warning.
