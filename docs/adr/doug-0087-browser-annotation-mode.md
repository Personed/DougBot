# doug-0087: Visual annotation mode in the browser

Status: accepted, 2026-11-29. This instance's own. Extends `docs/adr/doug-0078-browser-extension.md` (`meta.page`) and
the agent browser's live view (ADR 0040) with one shared visual element annotation contract.

## Context

When a person asks an agent to fix a visual bug, tweak a component, or inspect part of a web page, describing "the
second button on the top-right card" in prose is slow and ambiguous. Even attaching the page's text (`doug-0078`) or
taking a plain screenshot leaves the agent guessing which DOM node, CSS selector, or framework component corresponds to
the remark.

Visual annotation mode lets a person click directly on elements—either in their own browser tab beside the Chrome
extension side panel (Part A) or on an agent browser's `LivePicture` card (Part B)—to place numbered pins `#1..#10`,
write a note per pin, and attach both the annotated screenshot and structured DOM/framework metadata to their message.

## Decision

### 1. One shared message contract (`meta.page`)

`PageRef` (`packages/engine/src/page-ref.ts`, `packages/client/src/lib/page-ref.ts`) is extended with two optional
fields—no database migration is required since `messages.meta` is JSONB:

- `viewport?: { width: number; height: number; dpr?: number }`
- `annotations?: PageAnnotation[]` (at most 10 pins per message):
  `{ index, note, tag, id?, classes?, role?, accessibleName?, dataTestId?, selector, ancestorChain?, text?, outerHtmlSnippet?, rect: { x, y, width, height }, styles?, framework?: { kind?, component?, ancestors?, source?: { file, line?, col? } } }`

`POST /api/app/organizations/{orgId}/channels/{channelId}/messages` validates `page` with strict Zod bounds matching
`PAGE_LIMITS`, and `cleanPageRef` trims, bounds, and sanitizes every field on the way in.

**Annotated screenshot delivery:** the composited JPEG screenshot (with numbered bounding boxes `#1..#N`) is uploaded
through the existing `api.artifacts.upload` attachment flow and linked via `attachments` (`meta.artifacts`). Request
body limits (`apps/server/src/http/body-limit.ts`) remain unchanged.

### 2. Security: strict untrusted boundary & credential redaction

- **Untrusted DOM data (`untrustedBlock`):** in `pageRefLine` (`packages/engine/src/page-ref.ts`), only the person's
  own `note` on each pin is rendered outside `<external_data>` as trusted author intent. Every DOM-originated field
  (`url`, `title`, `tag`, `id`, `classes`, `role`, `accessibleName`, `dataTestId`, `selector`, `ancestorChain`, `rect`,
  `styles`, `framework.*`, `text`, `outerHtmlSnippet`) is wrapped inside `untrustedBlock("annotated element #N", ...)`,
  neutralising embedded envelope markers and hidden bidi/tag characters (`neutralizeUntrusted`).
- **Never collect secrets from inputs:** client-side scripts (`annotate-script.ts` and `browser-inspect.ts`) never read
  `.value` from `<input>` or `<textarea>` elements, skip text extraction on password/sensitive inputs
  (`type="password"`, `autocomplete` password/card/OTP, sensitive `name`/`id`), and redact `value="..."` attributes in
  `outerHtmlSnippet`. As defense in depth, `cleanPageRef` (`sanitizeOuterHtmlSnippet`) also redacts `value=` attributes
  on `<input>` tags server-side.
- **Runner secret redaction:** `browser.inspect` responses pass through `redacted` / `profileRedacted` in
  `apps/server/runner/handlers.ts`, and `browserLive.inspect` refuses inspection (`403 browser.hidden`) while another
  person holds private control of the browser.

### 3. Part A — Chrome Extension (`apps/extension`)

- **Zero new manifest permissions:** `activeTab`, `scripting`, and `optional_host_permissions` already allow
  `chrome.tabs.captureVisibleTab` and `chrome.scripting.executeScript`. `apps/extension/static/manifest.json` is
  unchanged.
- **Isolated Shadow DOM overlay (`apps/extension/src/annotate-script.ts`):** injected on demand in `world: "ISOLATED"`
  into `#__talos_annotate_root__` (`all: initial; position: fixed; inset: 0; z-index: 2147483647`). Highlights
  elements on hover, intercepts page clicks (`preventDefault`/`stopImmediatePropagation`), tracks scroll/resize with
  rAF-throttled repositioned pins `#1..#10`, offers an inline note popover, and exits cleanly on `Esc`.
- **Read-only framework micro-probe (`apps/extension/src/framework-probe.ts`):** injected on each pin click in
  `world: "MAIN"` using `document.elementFromPoint(x, y)` (piercing open shadow roots) to read React Fiber
  (`__reactFiber$*`: component displayName, ancestor tree, `_debugSource`/`_debugStack`), Vue (`__vueParentComponent` /
  `__vue__`), Svelte (`__svelte_meta.loc`), Web Components, and `data-testid`.
- **Panel bridge & canvas compositing (`apps/extension/src/panel.ts`, `protocol.ts`):** extends the `doug-extension: 1`
  bridge with `annotate-start|stop|remove|note|capture` and `annotate-state|update|captured`. On capture, the overlay
  hides cleanly for one frame, `chrome.tabs.captureVisibleTab` captures a JPEG, `panel.ts` draws bounding boxes and
  badges `#1..#N` onto `<canvas>`, and transfers the JPEG `ArrayBuffer` zero-copy to the framed app.
- **Web composer & message UI (`apps/web/src/components/PageBits.tsx`, `apps/web/src/lib/annotations.ts`, `ChannelPage.tsx`):**
  `PageBar` shows "Anotar elementos" next to "Usar esta página", editable pin chips and screenshot preview above the
  composer, and `PageRefLine` shows an expandable `"N anotações"` badge on sent messages.

### 4. Part B — Agent Browser (`BrowserCard` / `LivePicture`)

- **Direct CDP inspect RPC (`browser.inspect`):** `POST /api/app/organizations/{orgId}/agents/{agentId}/browser/inspect`
  dispatches `{ op: "browser.inspect", x, y }` to the runner (`apps/server/runner/browser.ts`, `browser-inspect.ts`),
  which runs a read-only `Runtime.evaluate` directly on the tab's CDP `PageLink` outside `agent-browser`'s daemon lock
  (never blocking or queued behind an active agent command).
- **Live overlay (`apps/web/src/components/browser/BrowserCard.tsx`):** adds an "Anotar" mode button on the live card.
  Clicks map through `toPage(p)`, call `api.browser.inspect`, render pins inside `.brw-cur-frame` (matching
  `AgentCursor.tsx`), and on "Anexar à mensagem" composite the current `LivePicture` frame onto `<canvas>` and hand the
  exact same `meta.page` + JPEG `File` to the channel composer.

## Consequences

- Agents receive both visual grounding (the annotated screenshot with `#1..#N` markers) and structured DOM/component
  metadata (selectors, bounding boxes, computed styles, React/Vue/Svelte component trees and source file locations) in
  one turn.
- No new Chrome Web Store permissions or database migrations are introduced.
- Future phases can extend `browser.inspect` to browser profile views or add keyboard shortcuts to enter annotation mode.

## Addendum 2026-12-11: DougBot's look

The overlay wears DougBot's identity, as its notch on a page an agent works on (`content/page-status.ts`): the bar
is that notch, always dark, with the DougBot logo where it starts (passed in as `logoSvg`, since the injected
function carries nothing of the extension's); what is hovered and marked is outlined in DougBot's green, the
numbered badges are green with dark numbers, the primary buttons are the green gradient and the note card is dark.
It no longer follows the page's light or dark scheme, as the notch never does.
