# doug-0081: One set of motion tokens for the web and desktop

Status: accepted, 2026-11-28. This instance's own. Builds on doug-0060 (animations with the Doug).

## Context

People called the app's screens stiff next to an interface that felt fluid, with the same layout. Measured side by
side, the difference was not more animation but its shape:

- The kit had a strong ease-out token (`--out`), but most enters didn't use it: menus, the dialog's scrim, pages, new
  messages, tips and lists ran on the keyword `ease-out`, which is 48% of the way in at a third of its time, so a
  short animation still read as moving. A strong ease-out is 87% there by then and spends the rest settling: the same
  duration feels faster and softer at once.
- Durations were written by hand in each sheet (160 ms, 180 ms, 0.22 s, 240 ms, 120 ms…), with a stricter set for one
  shape of the shell, so the same kind of thing moved at different paces on different screens.
- A new message only rose 6 px. A message sent by the person faded in, so the thing they had just done appeared later
  than their click.
- Menus grew from 98%, too little to read as coming from their trigger.
- The phone's dialog sheet faded in from 24 px instead of sliding up from the edge like a native sheet.
- Skeletons moved their background (a repaint of every block on every frame), and the rail's label glided by `top`
  (a layout on every frame).

## Decision

**Tokens, in `packages/ui/src/styles/tokens.css`, the only numbers a motion uses:**

| Token | Value | For |
| --- | --- | --- |
| `--out` | `cubic-bezier(0.23, 1, 0.32, 1)` (was `0.2, 0.8, 0.2, 1`: the same start, a longer settle) | every enter and exit |
| `--arrive` | `cubic-bezier(0.2, 0.9, 0.3, 1.15)` | a message landing (a hair past and back) |
| `--drawer` | `cubic-bezier(0.32, 0.72, 0, 1)` | a side panel's or a sheet's slide |
| `--spring` | `cubic-bezier(0.34, 1.4, 0.5, 1)` | a button coming back from a press |
| `--dur-fast` | 120 ms | presses, tips, exits |
| `--dur-pop` | 150 ms | menus, selects, popovers |
| `--dur-base` | 200 ms | dialogs, toasts, pages, rows that arrive |
| `--dur-msg` | 260 ms | a new message |
| `--dur-panel` | 240 ms | a panel or a sheet sliding |

Every shape of the shell uses the same tokens (the shorter override one shape had is gone).

**What moves, and how:**

- Dialogs: fade and scale from 97% with 4 px of rise, `--dur-base`; scrim fades with them. On a phone, a sheet slides
  up from the bottom edge on `--drawer` over `--dur-panel`, opaque the whole way, and back down on `--dur-base`.
- Menus, selects, popovers and hints: grow from 96% at their trigger with a 4 px slide, `--dur-pop`.
- A new message (never the history a page loads: only rows marked `entering`) lands from 8 px at 98%, from its own
  corner, on `--arrive` over `--dur-msg`. A message the person sends is never faded: it is there at once and rises
  12 px.
- Pages, a channel's first messages after its skeleton, tabs, typing lines, receipts: the same fades on `--out` and
  the tokens.
- Buttons go down on `--dur-fast` with `--out` and come back on `--spring`.
- Skeletons' sheen is a layer moved by `transform`, and the rail's label glides by `translate`.

**Rules that stay hard:** only `transform` and `opacity` animate (an opening or closing area that must push its
neighbours, as the activity bar above the composer does, is the one height that eases, once, never in a loop); no
blur animates; no `will-change` left on; nothing waits for an animation (the action already happened, an exit only
leaves); long lists stay virtualized and only new rows enter animated; no animation library; route changes keep the
plain fade of the main column (View Transitions froze the sidebar mid-slide, as `layout.css` records); and
`prefers-reduced-motion` turns every one of these off.

## Consequences

- Every existing `var(--out)` in the web and the desktop's own windows takes the new curve with no change at its call
  site.
- A new motion picks a token; a raw duration or curve in a sheet is a review comment.
- The phone app (React Native) keeps its own numbers (doug-0060); its sheets and new messages already move this way.

## Addendum · 2026-12-16 · Activity and navigation

The web shell and the desktop renderer use the same motion cues. A control responds to a press, a pending
write can light the progress bar, and a short highlight marks its result. A burst of writes gets one cue.
Silent mutations and background polling stay quiet. Errors keep their text and recovery action.

- Use `useMotionCue(ref, value, cue)` for an element that stays mounted. Pass the semantic value that changed,
  such as the root of a conversation tab or the delivery receipt. A timer tick or a new object with the same data
  must leave the content still. Use the kit's selected tab and panel styles for ordinary tab lists.
- A step icon or a receipt uses `--dur-fast`. A view, chart or tab uses `--dur-base`. Swapping the outer columns
  uses `--dur-panel`. The interface applies the new state immediately. Interrupting an animation never interrupts
  the action. Initial history, reduced motion and a hidden document skip the programmatic cue.
- In the sidebar customization dialog, the person picks the edge for conversations. The page shortcuts occupy
  the other edge. In the classic layout the choice moves the single sidebar. The local preference is scoped to
  the viewer and workspace on this device. Reset restores the left edge. The mobile web tab bar stays at the bottom.
- Numeric changes require a previous reading from the same mounted series with compatible labels, units and
  period. The previous mark, text and table all use the same raw data. A diagram uses the ordered simulation
  result for the reviewed revision. A new input clears the path. Previewing a scene uses the reviewed composition
  and shares line breaks with the renderer. Choosing a scene never starts an export.
