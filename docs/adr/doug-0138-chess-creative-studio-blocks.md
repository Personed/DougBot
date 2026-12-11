# ADR doug-0138: CHESS Creative Studio in Declarative Live Blocks

- Status: Accepted
- Date: 2026-12-05

## Context

`ADR 0113` established declarative live blocks (`@talos/ui/blocks/spec`, `show_block`) with first-class copy primitives (`tags`, `hook`, `slides`, `poster`, `fields`, `copy`, `timeline`, `actions`) rendered natively by the web and phone apps in the Vidro design system (`doug-0055`, `doug-0057`).

In practice, `@chess` (the marketing strategist of the Doug team, `packages/engine/src/doug-team/agents/chess.md`) supports a broader creative workflow that those initial V1 copy parts only covered partially:

1. **Batch post ideation ("Mesa de Pautas")**: Asking CHESS for weekly post ideas fell back to plain Markdown lists because `SpecBlock` only modeled a single finished piece rather than filterable, multi-selectable idea cards carrying strategic thesis, niche research signals, and target teammate assignment.
2. **Static copy and hooks**: Comparing hook angles or tweaking two words on a carousel slide or caption required a full extra LLM turn instead of live client-side switching and direct inline edits.
3. **Mixed copy vs. art direction and blind feed cuts**: Carousel slides mixed copy with art notes (`Rosa` receives visual direction alongside copy) and lacked an Instagram feed preview checking the `~125` character `"… mais"` fold before approval.
4. **Reels recording ergonomics**: `timeline` storyboards lacked scene stage tags, pacing/style metadata, and a 1-click clean Teleprompter reading view for recording.
5. **Closed-loop team handoffs**: Approval buttons emitted bare static `say` strings without carrying the person's inline edits to `@rosa`, `@sony`, `@mark`, `@social-media`, or Gestão/Cronograma.

## Decision

Extend the existing declarative `BlockSpec` contract backward-compatibly across `@talos/ui/blocks/spec`, `packages/engine`, `apps/web`, and `apps/mobile` — keeping zero LLM-generated HTML and full cross-platform Vidro parity:

1. **Pre-production ideation part (`type: "ideas"`)**:
   - Supports 1 to 12 `IdeaItem` cards (`id`, `format`, `funnel`, `title`, `thesis`, `signal`, `owner`, `selected`), optional `name`, `label`, `note`, and batch action labels (`developLabel`, `scheduleLabel`, `actions`).
   - Derives format filter pills automatically from `format` prefixes when two or more groups exist, tracks multi-select IDs in shared block state, and emits structured `developSay` / `scheduleSay` handoffs listing only the selected ideas.

2. **Reactive hook picker part (`type: "hooks"`)**:
   - Holds 2 to 5 `HookOption` items (`angle`, `text`, `recommended`) bound to `name` in block state (defaulting to the recommended option or first item).
   - Pairs directly with existing `{name}` interpolation in `slides[0].title`, `poster.title`, `timeline[0].text`, `copy.text`, and `actions[*].say` so switching A/B/C updates cover, script opening, caption, and handoff message simultaneously with zero model round-trips.

3. **Studio extensions to `slides`, `poster`, `copy`, and `timeline`**:
   - `slides`: adds optional `art` per slide (art direction note for Rosa), `editable`, `preview: "instagram"`, `account`, and `name`. Sparse per-slide overrides (`{ [index]: { title?, text?, art? } }`) live in shared block state so unedited fields on a slide keep reacting to `{name}` hook switches. Includes `instagramCaptionFold(text)` (125-char fold calculation) and paired `Modo Estúdio ↔ Preview Feed` rendering.
   - `poster`: adds optional `art`.
   - `copy`: adds optional `editable`, `preview: "instagram"`, and `name` for inline caption editing and fold indicator.
   - `timeline`: adds optional `stage` per beat plus `pace`, `style`, and `teleprompter` (`Storyboard ↔ Modo Teleprompter` + clean `spokenScript` copy).

4. **Edit propagation into handoff messages**:
   - When any `editable` `slides` or `copy` part has user edits in shared state, `viewBlock` appends a concise localized summary of those edits to `actions[*].say` and `send.text` (clamped to `BLOCK_LIMITS.sendChars`). Unedited blocks produce the exact same `say` / `send.text` as before.

5. **Localized UI words and CHESS/specialist playbooks (`packages/engine/src/chess-studio.ts`)**:
   - Add `copyStudioWords(locale)` in `packages/ui/src/blocks/spec.ts` (matching `videoTemplateWords`) so Web and Mobile share consistent pt-BR/en studio strings with zero semicolons or em dashes (`ui-polish` rule 21).
   - Inject `creativeStudioPlaybook(agent)` into `system[2]` in `packages/engine/src/context.ts` for interactive runs with tools (`chess`, `rosa`, `sony`, `mark`, `jev`, excluded for right-hand and routine runs), preserving both `system[0]` and the org-cached `system[1]` prefix, and expand `BLOCK_MANUAL` in `packages/engine/src/blocks.ts`.

6. **Expanded Visual Studio & Ops Parts (Ideas #1–#12)**:
   - **`schedule_grid`** (#1): weekly day-slotted lineup (`Grade Semanal`) paired with a 3x3 Instagram profile grid preview (`Raio-X 3x3`), day shifting, and one-tap cronograma handoff.
   - **`art_review`** (#2): Rosa's proofing board with A/B/C variants, `Feed 4:5` / `Reels 9:16` / `1:1` aspect ratio toggle, Instagram/TikTok Safe Zone HUD overlay, and tap-to-drop spatial revision pins.
   - **`timeline` cut review** (#3): optional `reviewable`, `durationSec`, `previewUrl`, playhead scrubbing, burned-caption toggle, and per-scene `OK / Ajustar` flagging propagated into `say` / `send.text`.
   - **`ad_preview`** (#4): Meta/Instagram/Google/LinkedIn sponsored creative card paired with live `slider`/`compute` metrics.
   - **Progressive studio reveal** (#5): Vidro shimmer skeleton in `LiveBlockCard` while block specs hydrate plus staggered entrance animation respecting reduced motion.
   - **Collaborative team voting & attribution** (#6): optional `collaborative: true` on `hooks` and `ideas` tracking per-user picks under `${key}_votes` in `block_states` and surfacing last-editor attributions.
   - **`channel_draft`** (#7): channel-shaped editable drafts (`email`, `linkedin`, `whatsapp`, `instagram`, `slack`) with preset tones and inline subject/body editing before approval/send.
   - **`meeting_actions`** (#8): post-call decisions card paired with inline-editable owner/due-date action items.
   - **`scope_builder`** (#9): toggleable deliverable modules storing picks in `${name}_picks` and feeding live numeric subtotal, item count, and optional cost directly into `compute` formulas before evaluation.
   - **`compare`** (#10), **`checklist`** (#11), and **`references`** (#12): side-by-side A/B/before-after comparisons, go-live readiness tracker with pending nudges, and saveable `https://` swipe-file trend references.

## Consequences

- Existing V1 specs, polls, sector cards, and `video_templates` blocks continue parsing and rendering identically.
- Both Web (`apps/web/src/components/blocks/SpecBlock.tsx`) and Mobile (`apps/mobile/src/features/blocks/SpecBlock.tsx`, `PieceViewer.tsx`) render the full creative studio natively in Vidro without any WebView or database migration.
- Collaborators' inline slide/caption edits and hook choices sync via `block_states` and automatically reach CHESS both in `blockStateNotes` and in approval button messages (`say`), enabling direct delegation to Rosa, Sony, Mark, and Gestão/Cronograma.
