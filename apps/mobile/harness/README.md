# The screen harness

The real phone app (`app/`, every screen and its navigation) on the web, against a fixture server, so a screen can be
looked at and photographed without a phone or a simulator. It is how the redesign is checked against its mockups
(docs/adr/doug-0057-redesign-vidro-celular.md): same width, same frame, same sample workspace.

```sh
bun run mobile:harness                # = apps/mobile/harness/up.sh: fixtures on :8098, the app on http://localhost:8099
apps/mobile/harness/up.sh server      # restart only the fixture server (after editing fixtures)
node apps/mobile/harness/shoot.mjs --out shots --theme dark home=http://localhost:8099/ dm=http://localhost:8099/chat/<id>
```

**Every screen, scored against the mockups.** `screens.mjs` lists each screen by name: its path, the mockup it is
measured against (`mock`, the mockups' `phone.html?s=<key>`) or, with no mockup of its own, the mocked screen of its
kind (`like`), and the step before the photo (the working line's "ver", words typed in Procurar, the card's description
pressed open, the composer's live voice) or the finger held for it (`drag`: the board's `cronodrag` and `listdrag`, a
hold then a move by a fixed offset, the finger still down for the photo; `shoot.mjs --drag`).

```sh
cd apps/mobile
# The mockups at the same frame (the switcher's two screens live in their own approved file):
node harness/shoot-all.mjs --render-mocks /path/to/talos-redesign-mocks/phone.html --out mocks
node harness/shoot-all.mjs --render-mocks /path/to/phone-ws.html --keys wslista,wssheet --out mocks
# Every screen in dark and light, and the SSIM of each against its mockup (shots/ssim.json):
node harness/shoot-all.mjs --out shots --mocks mocks
node harness/shoot-all.mjs --out shots --mocks mocks --only chat,grupo --themes dark
```

SSIM (`ssim.py`, numpy and Pillow) is a guide, not the score: the sample's words and pictures differ from the
mockups' in places, so the rubric (layout 30, components 20, color and glass 20, type 15, spacing 15) is read from the
side-by-side photos.

- **Not in the app.** Only `TALOS_HARNESS=1` on the web turns it on (`metro.config.js`): expo-router's
  `renderRootComponent` becomes `entry.tsx`, which loads Skia's CanvasKit before any screen module runs and draws the
  phone's status bar and home bar; the native-only modules become the stand-ins in `web/` (SecureStore over
  `localStorage`, the browser's WebRTC, the iPhone's safe-area insets, and a call with an agent already live, 42
  seconds in and listening, `web/phone-agent-call.ts`, for the `voz` mockup). A build never sets it. The stack's own
  bar on the web is drawn at the iPhone's 44 under the status bar (`PushedHeader`), not the web's 64.
- **The data** is `fixtures.ts`: the mockups' fictional studio (Estúdio Farol, Ana, Doug, Rosa, Sony, Kiara, Junin,
  Café Aurora, Vento Sul, Ipê). `server.ts` answers every route `@talos/client` calls: what `fixtures.ts` names,
  completed from the client's own types (`shapes.ts`), and every other route with an empty answer of the right shape
  (`defaults.ts`), so a screen nobody filled draws as an empty workspace, never as an error. Unknown routes are logged
  as `MISSING`.
- **Error states**: `HARNESS_FAIL=<pattern> apps/mobile/harness/up.sh server` makes every API request whose path
  matches answer 500, e.g. `HARNESS_FAIL='/channels/[^/]+/messages$'` (a conversation's messages) or
  `HARNESS_FAIL='^/api/app/'` (every workspace route).
- **Slow states**: `HARNESS_HANG=<pattern> apps/mobile/harness/up.sh server` makes every API request whose path
  matches never answer, e.g. `HARNESS_HANG='/artifacts/[^/]+$'` (a file card waiting on its details).
- **No portal here**: `HARNESS_PORTAL=elsewhere apps/mobile/harness/up.sh server` makes the server's approval portal
  another workspace's (`portal: false` in `GET /me`, the portal's routes 404 `portal.off`): Portal says "Em breve".
- **Signed out**: `HARNESS_SIGNED_OUT=1 apps/mobile/harness/up.sh server` answers no session, so the app opens on
  Entrar (its first question: the QR code, then TALOS Cloud). With `HARNESS_CLOUD=1` too, the server says it is
  TALOS Cloud, as the app's default server does.
- **No file watching**: Metro runs in CI mode (a busy machine runs out of inotify instances). Run `up.sh` again after
  editing the app; its transform cache keeps that to seconds.
- **The frame**: 390×844 at 3×, insets of the mockups' frame (52 on top, 34 at the bottom; `?top=47` for an iPhone
  14's), `?chrome=0` without the status bar. Light or dark follows the browser's `prefers-color-scheme`
  (`shoot.mjs --theme`).
- Real blur is the browser's `backdrop-filter`, where the phone uses `BlurView`; Skia draws with CanvasKit. Fonts are
  the app's own (expo-font).
