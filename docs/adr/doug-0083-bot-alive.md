# doug-0083: Agents' faces alive everywhere, as the avatar kit's board

Status: accepted, 2026-11-28. This instance's own. Changes where the avatar kit 0.3 stays alive (the kit's own guide
left it to the owner) and builds on the CSS motion of doug-0084.

## Context

The avatar kit 0.3 (`packages/ui/src/brand/talos-avatares.js`, `BotVivo`) draws each bot with volume, a material and
its own motion and states (`ok`, `pensando`, `trabalhando`, `pedindo`, `terminou`, `dormindo`); its board shows them
all alive, turning, blinking and looking at the pointer. The app mounted it alive only at the 56 and 112 px faces and
as a still portrait everywhere else, so in the chat the face beside a reply was still and the line under it said
"Pensando" with three generic dots. The owner asked for the faces animated as on the board, everywhere.

The kit's own measurements (a Chromium, 36 px faces): 30 alive in glass hold 60 fps, 100 fall to 14; 100 alive and
flat (`chapado`) hold 60; a still one costs nothing.

## Decision

- **Every agent's face in view is alive**: chat, conversation list, rail, headers, mentions, profile. `Avatar` no
  longer picks still by size; `parado` stays a prop for a caller that wants a portrait.
- **One budget for the page** (`packages/ui/src/components/bot-budget.ts`): one `IntersectionObserver` for every kit
  face. The faces in view take glass up to `GLASS_ALIVE` (24), the next ones the flat material, still alive, up to
  `ALIVE_MAX` (96), and only past that a face stands still. A face at work comes first, then the larger ones, then the
  one that already has glass (no face changes material while it stays in view). Faces out of view count for nothing;
  the kit already stops drawing them.
- **The eyes follow the pointer** while a face is alive in glass, as on the board; never on a flat or still one.
- **The run's state in the kit's words** (`botStateOfRun`/`botStateIn` in `packages/client/src/realtime/streams.ts`):
  `pensando` before the first call and between calls, `trabalhando` while a call runs, the computer takes a step or
  the words arrive, `pedindo` while it waits on an approval or a held call (and when its presence says it waits on
  you), `terminou` once it ends, then `ok`. `terminou` holds 4 s, a hair over the kit's celebration turn (3.87 s), so
  the turn is never cut.
- **The working line under the reply** shows the agent's own face, alive in that state, where the three dots were;
  the words and "ver" stay. The green line under an agent's name at work drops its dots too: its face beside it says
  it.
- **The Doug** is the kit's Doug (the same green piece with the black head) wherever a canvas draws; the official logo
  stays where none does.
- **One motion a face**: doug-0084's breath, hop and working bob never apply to a face the kit draws, and the CSS
  "working" bubble shows only on a face drawn still (the SVG, a photo, the logo). The CSS stays as the fallback where
  there is no canvas (`BotFace`).
- Reduced motion: the kit reads `prefers-reduced-motion` itself and stops. No WebGL2: the kit falls back to the flat
  material. No canvas (tests): the SVG `BotFace`.

## Consequences

- A page full of faces costs at most 24 glass faces and 72 flat ones drawing at 30 fps (small faces), measured in the
  pull request with the conversation list full and a chat open.
- The phone app (React Native) keeps its own drawer: the kit paints on a browser canvas.

## Addendum 2026-11-30 (phone app — React Native)

The phone app (`apps/mobile`) now renders the same live avatar kit 0.3 faces everywhere a bot appears (conversation
list, chat messages, DM and group headers, mentions, agent profile, team, and the working line), sharing the same
source of truth with web and desktop:

- **Shared kit data & identity** (`@talos/ui/brand/bot-kit`, wrapping `talos-avatares.js`): `FIGURA_DA_FORMA`,
  `opcoesDoBot`, `kitFaceSpec`, `kitPalette`, and `kitSvg` drive both web (`BotVivo.tsx`) and mobile (`bots.ts`,
  `BotVivoMobile.tsx`). No copied figure, color, or trade tables remain in `apps/mobile`.
- **Shared motion equations** (`@talos/ui/motion/bot-motion`): pure Reanimated `"worklet"` port of the kit's 6
  states (`ok`, `pensando`, `trabalhando`, `pedindo`, `terminou` with the 4 s celebration hop, `dormindo`), blinking,
  wandering, and 3.87 s work turns. Verified under both iOS release and web dev worklets transforms
  (`motion-worklets.test.ts`, `worklets-invariants.test.ts`, `ui-thread-guard.test.ts`).
- **Shared budget & state resolution** (`@talos/ui/brand/bot-budget`, `@talos/client/lib/bot-state`): the phone
  runs one singleton budget (`MOBILE_GLASS_ALIVE = 10`, `MOBILE_ALIVE_MAX = 20`) where working faces preempt resting
  ones into glass and faces past the cap stay still (`kitSvg`), plus `publishChannelStreams` / `useAgentLiveBotState`
  mapping `botStateIn` and the shared 4 s `createFinishTracker` celebration window.
- **Single UI-thread clock & hybrid Skia/Reanimated drawer** (`apps/mobile/src/agent/bot-clock.tsx`,
  `BotVivoMobile.tsx`): one shared `useFrameCallback` (guarded by `apps/mobile/src/lib/ui-guard.ts`, paused in
  background or when zero live bots exist) drives all live faces. Hero faces (`>= 64 pt`, such as profiles and empty
  team) and `terminou` happy arcs draw on Skia `<Canvas>` (`BotLiveSkia`); list, chat, and header faces (`20..63 pt`)
  combine a cached static kit 0.3 shell with UI-thread Reanimated eye and asking-seal layers (`BotLiveLayer`), avoiding
  per-row `<Canvas>` allocation during scrolling (60.5 fps, p50 16.7 ms, p95 16.8 ms, max 16.8 ms, 0 dropped frames
  across a 200-conversation scroll vs 60.2 fps static baseline). Faces under 20 pt, off-budget rows, paused screens,
  and Reduce Motion render cached static `kitSvg` with zero hooks.
- **Kit Doug & working line parity**: right-hand agents (`builtin === "right_hand"`) draw as the kit's Doug (green
  glass piece with centered glossy black head and white pill eyes) everywhere including profile; `ChatTitle` drops the
  three working dots and `WorkingLine` replaces the spinning ring with the working agent's live 24 pt face.

## Addendum 2026-12-03 (one face, still or alive)

The web drew a still face with the identity's older SVG forms, so ROSA was a pink square at the top of her conversation
and a flower beside her messages. `BotFace` now draws the kit's own figures, from `bot-figures.gen.ts` (generated by
`packages/ui/scripts/bot-figures.ts`, so the kit's 260 kB stay out of the first paint) through `bot-still.ts`, which the
phone shares. The product's mark (`Logo`, `marca`) keeps the identity's drawing.

## Addendum 2026-12-08 (a free agent is never the bare squircle)

Only six trades had a figure, so every other free agent (the personal team's Clara, Duda, Gabi, Rui…, any agent with no
role) was the SVG drawer's `squircle`, the old form the kit keeps for compatibility, and a team of them read as the same
blob in two colors. `botDoAgente` now answers `figura`, a free figure of the kit, when none of the six trades matches:
by trade from `FIGURAS_DOS_OFICIOS` (agenda → calendário, estudos → lâmpada, clientes → maleta, …), else one of
`FIGURAS_SEM_OFICIO` by the handle's hash; "contas" and "gastos" join money's form. `forma` stays `squircle` under it, so
the SVG drawer, a photo's clip and the emails' pre-drawn pictures keep drawing as before; the kit (`kitFaceSpec`) and the
still face (`stillFaceSpec`, from `bot-figures.gen.ts`, which now carries every free figure) draw the figure, on the web,
the Mac and the phone alike. An agent whose trade already had a form keeps its face, and a look picked by hand still
wins. `packages/ui/test/talos-time.test.ts` and `bot-still.test.ts` hold it.

## Addendum 2026-12-09 (the look's material and figure, and the still portrait)

The kit draws three materials (vidro, pelúcia, chapado) and every free figure, but an agent's look could only pick a
shape, a color, the eyes and an accessory. Anywhere a face could not be alive (the desktop app at rest, a CPU renderer,
a machine without hardware WebGL2, a page past its count of living faces) it fell back to the flat SVG, so the same agent
read as glass on one screen and as a flat sticker on another.

- The look (`agents.appearance`, jsonb, no migration) takes `material` and `figure` (`AGENT_MATERIALS`,
  `AGENT_FIGURES` in `packages/tokens/src/look.ts`, checked by the server's schema and `validateAppearance`). A figure
  is a look picked by hand (`pickedLook`) and draws over the squircle; a material alone keeps the bot the trade gave.
  The web's Aparência (`AgentFields.tsx`) and the phone's (`AgentLookScreen.tsx`) show a Material row first and the
  figures after the shapes.
- The budget's flat tier still wins over the look's material: a page past its glass count draws chapado, whatever was
  picked.
- A face that is still where a living one isn't allowed is a portrait: `BotPortrait` mounts the kit off screen once
  per bot, state, size, ground, material and pixel ratio, takes its canvas as an image and keeps it (at most 300, drawn
  a few per frame). The SVG shows until it is ready and stays where the kit can't draw (no 2D canvas, size `xs`).
  The kit itself turns glass and plush off on a software renderer, so there the portrait is the flat material.
- The phone's Skia renderer has glass and flat only: a look in pelúcia draws as glass there until it has a plush of
  its own.

`packages/ui/test/bot-material.test.tsx` holds it.
