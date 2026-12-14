# ADR doug-0147: The phone app keeps still and solid

- Status: Accepted
- Date: 2026-12-07
- Amends: docs/adr/doug-0060-animations.md, docs/adr/doug-0083-bot-alive.md (on the phone)

## Context

The iPhone app (TestFlight 1.0.1, build 81) was killed by iOS on an iPhone 13 Pro while it went to the background:
`0x8BADF00D`, "scene-update watchdog transgression … exhausted real (wall clock) time allowance of 10.00 seconds",
thermal state "serious". The main thread sat in `-[UIWindowScene _prepareForSuspend]` →
`CABackingStoreCollect`, waiting on a Core Animation lock while the app's own CPU time in those 10 s was under one
second. The person saw "TALOS falhou".

Every decorative animation, looping mark, live Skia shader and blur or Liquid Glass view of our own keeps the render
pipeline and the GPU busy, warms the phone and adds layers iOS must collect before it suspends the app. An earlier fix
(`useLoop`, `apps/mobile/src/agent/loop.ts`) already moved the looping marks off React renders for the same watchdog.

The owner's call: a stable, light and fast app comes before animation and design.

## Decision

1. One switch, `CALM` in `apps/mobile/src/ui/calm.ts`, on. Every moving or translucent part already had a still or
   solid branch for the system's Reduce Motion and Reduce Transparency; `CALM` turns those branches on for everyone:
   - the theme's `reducedMotion` is always true (`useReducedMotionSetting`, `makeTheme`), so springs, pops, the send
     button's shockwave, the dictation bridge shader, the live bot avatars, skeleton pulses, sheens, orbits and the
     launch and workspace-switch walks keep still, and `useStillMotion` is always still;
   - Reanimated's own default is `ReduceMotion.Always` (`ReducedMotionConfig` in `AppProviders`): every `withTiming`,
     `withSpring`, `withRepeat` and layout animation ends at its target at once, including any that forgot to read the
     theme;
   - the shared clocks never run: `useLoop`, `useFrameTime` and the bot clock (`bot-clock.tsx`);
   - after a send the button gives way at once (`useSendPop`), with no pop to hold for;
   - `Glass` draws its opaque surface on iOS as it does on Android, and `useReducedTransparency` (with the island's
     copy) is always true: no `BlurView` or `GlassView` of our own.
2. The system's own chrome stays: native navigation transitions, the native tab bar and headers, sheets and alerts are
   UIKit's and cheap.
3. Bringing motion back is turning `CALM` off, and only after the watchdog is understood and measured on a hot phone.

## Addendum 2026-12-07: light motion

The still app read as frozen: nothing came in when it opened or switched workspace, nothing answered coming back to
it, and the Doug at work in a conversation stood still beside dots that didn't move. The owner asked for a little
motion back, light and never abusive, with the OpenDoug phone app as the reference: it animates on iPhones without
the watchdog because every entrance there is short (200 to 300 ms of opacity and a rise of 8 to 12 points, on one
ease-out curve), every loop is a transform on the UI thread, and a loop runs only while its screen is focused and the
app is in front.

`CALM` stays on. Light motion is a short list of exceptions in `apps/mobile/src/ui/motion/light.ts` (numbers in
`light-logic.ts`):

1. **Entrances.** The tab roots come in when the app opens (as the launch splash leaves, whose fade out now runs
   instead of a cut) and when the workspace changes: the title block, then the content, 280 ms, a 10-point rise, 60 ms
   apart (`useEntranceStyle`, asked by `playEntrance`). A workspace switch shows its name on a plain sheet that fades
   (`SwitchLight`), with no shader, walk or frame clock. A message that arrives in a conversation rises in again (the
   list's `ENTER`).
2. **Coming back.** When the app returns from the background, the header's mark wakes: a scale from 0.86 to 1, once
   (`useWakeStyle`).
3. **Loops while an agent works.** The hopping Doug and the typing dots, the recording bars, the stop square's breath
   and the running call's breath move again (`useLoop`), and the Doug's faces blink every few seconds. The thinking
   drift and the sleeping breath, which redraw a canvas every frame, and the live bot avatars' clock stay still.

Rules that keep it safe: each animation says `ReduceMotion.Never` to Reanimated and reads the system's Reduce Motion
itself (`useLightMotion`), so the global `Always` still ends everything else; a loop runs only while `loopRuns` holds,
which stops it the moment the app is not `active` ("inactive" included, which comes before suspending); nothing in it
is a blur, a shader, a frame callback or a React render per frame. `apps/mobile/test/calm.test.ts` holds the list.

## Addendum 2026-12-09: opening and closing

The app still read as stiff next to other phone apps: with Reanimated's default at `Always`, everything a tap opens or
closes (a section, "Hoje", a long message's "Ver mais", a row's details, the list over the composer, the search's
Cancelar, a row added or removed) appeared and vanished in one frame, and the kit's press (`PressScale`, on every
button) and the send button jumped to their pressed size and back. The owner asked for the fluid open and close of the
apps they compare against.

Opening and closing joins light motion, on the same grounds as the entrances: it is one-shot, started by a finger, a
few hundred milliseconds long, and only opacity, a short rise and the layout's own spring on the UI thread. Nothing in
it loops, so nothing of it is drawing while the app leaves the screen.

1. **One motion for every open and close.** `useOpenMotion` (`light.ts`) gives `in`, `out`, `rise`, `fromEnd`,
   `toEnd` and `slide`, or nothing while the system's Reduce Motion is on. What a tap shows fades in for 180 ms; what
   it hides fades out in 120 ms; what moves or grows to make room glides on one spring close to iOS's own "snappy"
   (damping 36, stiffness 440, mass 1: a damping ratio of 0.86, settled in about 350 ms). A value a tap turns (a
   chevron) takes the same spring, `OPEN_SPRING`.
2. **The press gives under the finger again.** `PressScale` and the send button spring down and back, and the send
   button turns into stop on a spring, unless the system's Reduce Motion is on.
3. **Where it runs first.** Grouped lists, the search field, "Hoje", the composer's format bar and hold hint, the
   mention and channel lists, a long message and an approval's email, a tool call's details, the return line, the
   connectors' tiles, and the lists of tasks, routines, missions, search and "Novo".

`apps/mobile/test/calm.test.ts` holds the spring's range, the presets' `ReduceMotion.Never`, the press, and a count of
motion still gated by the theme's still switch (dead under `CALM`) that only goes down.
