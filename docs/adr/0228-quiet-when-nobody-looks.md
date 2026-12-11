# 0228. Quiet when nobody looks (`watchSight`)

- Status: Accepted
- Code: `@talos/ui` `packages/ui/src/sight.ts` (`Sight`, `IDLE_MS`, `sight`, `onSight`, `watchSight`), `sky/engine.ts` (`skiesHeld`), `agent/live.ts` (`agentMotion`, `wakeLiveAgents`), `components/Avatar.tsx`, `components/BotVivo.tsx` (`botVivoPaused`), `components/PixelSpinner.tsx`, `hooks/useNow.ts`, `styles/doug.css`; web `apps/web/src/desktop.css`, `lib/sounds.ts`, `lib/sight-polling.ts` (`bindPollingToSight`), `main.tsx`.

## Context

Desktop windows keep background rendering active so realtime state stays current, which caused idle tabs and minimized windows to keep GPU/CPU busy driving pixel skies, sprite animation loops, WebGL `BotVivo` glass avatars, CSS keyframe loops, query polling timers, and open Web Audio contexts even when nobody was looking at the app.

## Decision

1. **Unified sight signal (`watchSight` & `<html data-sight>`)**:
   - `watchSight(idleMs = IDLE_MS)` tracks `visibilitychange`, window `focus`/`blur`, `pointerover`/`pointerout` (`relatedTarget === null` so hovering on a secondary display stays `present`), and keyboard/pointer/wheel/touch input.
   - Emits `"hidden" | "away" | "idle" | "present"` and mirrors non-present states onto `document.documentElement.dataset.sight` (omitted while `"present"`).

2. **Pause animations cleanly while preserving TALOS glass motion tokens (`doug-0081`, `doug-0083`, `doug-0084`)**:
   - **Present**: all skies, `BotVivo` WebGL glass bots, pixel agents, spinners, and timers behave normally under TALOS's existing budgets and tokens.
   - **Idle** (visible, no input for 2 minutes): skies stop; pixel agents (`agentMotion`), `BotVivo` (`botVivoPaused`), and CSS-fallback resting bots pause unless actively working (`thinking`/`writing` or kit `pensando`/`trabalhando`), so background agent progress remains visible without idle breathing churn.
   - **Away / Hidden**: skies, pixel agents, `BotVivo` (`atualizar({ parado: true })` without unmounting WebGL), `PixelSpinner`, `useNow`, and infinite CSS animation loops (`animation-iteration-count: 1 !important` on `html[data-sight="away" | "hidden"]` in `desktop.css`) pause cleanly until sight returns.

3. **Polling and audio suspension**:
   - `bindPollingToSight()` syncs `@tanstack/react-query`'s `focusManager.setFocused(sight() === "present")`, pausing non-background `refetchInterval` polls whenever the window leaves `"present"`, and `main.tsx` gates periodic version checks on `sight() === "present"`.
   - `apps/web/src/lib/sounds.ts` suspends its `AudioContext` `RELEASE_MS = 1500` ms after unlock and after the last played cue finishes, resuming only to play timely sounds (`<= LATE_MS`).

## Consequences

- Idle and backgrounded web/desktop windows drop to zero animation frames, zero idle audio device hold, and zero periodic polling while resuming seamlessly on the first interaction or focus event.
