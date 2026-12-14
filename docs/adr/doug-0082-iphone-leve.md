# doug-0082: a light iPhone app

- Status: accepted
- Date: 2026-11-28
- This instance's own decision.

## Context

The owner asked for a "super light" iPhone app with premium motion: no white flash on opening, loading shapes that
become the content without a jump, short native transitions, light lists, nothing animating off screen, Reduce Motion
respected. Measured on the code as it was (`main` at `eaf0f357b0`):

- The production iOS bundle (`expo export --platform ios`, Hermes bytecode) was 33.95 MB (13.78 MB gzipped). Over half
  of it is the thirteen translations, bundled whole because Metro puts the `import()` of each language into the one
  native bundle (they run only when that language is chosen).
- Expo's Metro config leaves `inlineRequires` off. With it off, the launch ran almost every module of the app before the
  home showed: 3,847 of 3,901 on the screen harness, every screen's included.
- The native window under the screens was never painted: iOS's white showed between the launch image and the first
  drawing, behind a rising sheet and around the keyboard in the dark theme.
- Seven looping animations (the skeleton's pulse, a working agent's ring, the waiting mark, the recording dot, a
  widget's loading sweep) kept running on screens under a pushed one, which the native stack keeps mounted.

## Decision

1. **Modules run when first used.** `metro.config.js` turns `inlineRequires` on over Expo's defaults. Imports for their
   side effects alone still run in order at the top.
2. **The window is the theme's background**, set with `expo-system-ui` from the root layout as soon as the theme is
   known (before the native launch image goes) and again on a change of theme.
3. **Loops stop off screen.** `useStillMotion` (`ui/motion/still.ts`) is still with Reduce Motion or on a screen that
   isn't showing (`LivePause`, already set by the screens' focus); every file with a `withRepeat` reads it or
   `useLivePaused`, held by `test/motion-offscreen.test.ts` (the call's bar and the Home's widgets swaying under an
   editing finger are always on screen, and listed). The loops cancel when they stop.
4. **Skeletons become content in place.** The quiet rows are the rows' own height (76), so the loaded rows take their
   place with nothing moving; a section's full list ("Ver todos") shows the quiet rows instead of the word
   "Carregando". No fade over the swap: one tried on Conversas left the list empty for about 300 ms between the quiet
   rows and the rows, frame by frame on the screen harness.
5. **Live files load only where they open.** The root of `@talos/client` re-exported the whole of live files
   (`export * from "./live"`), so every screen that imported the client loaded Yjs, `lib0` and `@talos/live` at
   launch (104 modules before the home). The root now exports the light part (`live/light.ts`: the API, its queries,
   events, signals and types); the socket, the room and its hooks come from `@talos/client/live`, imported by the
   live-file screens of the three apps and their tests; `live/api.ts` takes `fromBase64` from `@talos/live/base64`.
6. **Light lists.** A section's full list of conversations is a `LegendList` (virtualized, recycled; already the
   conversation's list, so no new dependency; FlashList would be a second library for the same job). The rows of the
   lists that grow long (tasks, the task manager's ended and returning work, the Vault's items, the calendar's days,
   the island's notices) are memoized.
7. **Short native transitions.** Pushes stay the platform's own (iOS's length); the cross-fades (Reduce Motion's
   push, a picture opening full screen) last 200 ms.

## Consequences

- The production bundle grows 1.6% (34.49 MB; 13.86 MB gzipped): `inlineRequires` writes a `require` at each use.
  The launch runs 1,498 fewer modules before the home (2,349 of 3,906 on the harness, none of live files). The harness runs the app in
  development on desktop Chrome, where loading the bundle dominates, so its time to the home moved little (median of
  seven: 3,368 ms to 3,178 ms); a phone's Hermes runs bytecode, where running modules is the launch's work. No iPhone
  was measured.
- Shrinking the bundle itself means not shipping every translation inside it (downloading the chosen one, or
  shipping them as compressed assets): a change of its own.
