# doug-0084: Avatars that feel alive, at the price of CSS

Status: accepted, 2026-11-28. This instance's own. Builds on doug-0060 (animations with the Doug) and uses the motion
tokens of doug-0078 (`--out`, `--spring`, `--dur-fast`, `--dur-base`), which already exist on every build.

## Context

The avatar kit 0.3 made the bots their trade's figure and gave the large faces (`lg`, `xl`) the kit's own live drawing.
In lists and the chat a bot is a still picture of its drawing (one decoded image shared by every face alike), which
moves only at work (the body bobs, the eyes scan, a bubble of three dots from the 36 faces up). At rest it was a
sticker, a reply's end showed only its happy eyes for four seconds, faces popped in as rows arrived, a photo appeared
at once over nothing, and a face that opens a profile gave no feedback under the pointer.

## Decision

All of it is CSS on what is already drawn, `transform` and `opacity` only (`components.css` and `doug.css`):

- **At rest a bot breathes**: 2% up from its floor, once every 6.4 s, each face at its own place in the breath
  (`--bot-fase`, a number from its name), never on the 18 px faces of receipts and lines of text.
- **At work** it keeps the kit's bob, scan and bubble. The Doug's logo and an agent's photo, which had no motion at
  work, bob like the drawn bots.
- **A reply that just ended** (`terminou`, the four seconds `AgentAvatar` already gives) is one 560 ms hop on
  `--spring`, then the breath again.
- **A face arrives** (a row, a message, a menu) fading in from 92% on `--out` over `--dur-base`, with `backwards` fill
  only so its own transforms stay free once it is in.
- **A photo** loads over its placeholder (the initials, in the same grid cell) and fades in once decoded
  (`data-loaded`); one already in the cache is there at once. The initials go once it is there.
- **A face that is the whole button** (a profile trigger) lifts 1 px and 4% on hover, gives to 95% on a press and comes
  back on `--spring`.

Lightness:

- No timer, no loop and no React state per face. One shared `IntersectionObserver` (`avatar-motion.ts`) marks a bot
  out of sight with `data-offscreen` on the element itself, and every loop of that face pauses there.
- The kit's live drawing (`.ac-bot--vivo`) is left to its own loop: none of these rules applies to it.
- `prefers-reduced-motion: reduce` leaves every face still: none of these rules exists outside
  `prefers-reduced-motion: no-preference`, and the kit's own rule stops what it moves.

## Consequences

- Fifty faces in a list cost fifty small composited layers breathing and one observer, nothing per frame on the main
  thread.
- The phone app (React Native) keeps its own motion (doug-0060).

## Addendum 2026-11-28

The kit's live drawing now shows on every agent's face in view (docs/adr/doug-0083-bot-alive.md). The CSS above stays
as the fallback where no canvas draws, and none of it applies to a face the kit draws.

## Addendum 2026-11-30 (phone app — React Native)

The phone app now uses the same kit 0.3 motion equations (`@talos/ui/motion/bot-motion`) on Reanimated's UI thread
via a single shared clock (`apps/mobile/src/agent/bot-clock.tsx`), replacing static portraits and custom working rings
with the kit's breath, blink, gaze, work turn, asking seal, and 4 s celebration hop. See the 2026-11-30 addendum in
`docs/adr/doug-0083-bot-alive.md`.
