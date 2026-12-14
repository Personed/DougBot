# doug-0163: The agent's own wallpaper, drawn from its avatar

Status: accepted. This instance's own. 2026-12-09. Amends ADR 0058 §15 (the desktops' look) and, on the agent's
desktop only, the browser's start page (ADR 0101).

## Context

Every agent's desktop had the same wallpaper (the stage, the team behind the counter, the signature). What told a
person whose computer they were looking at was the agent's Chrome: started on its desktop with nothing to show, it
opened the agent's start page, a tab with the agent's name, a clock and the date. On a desktop that reads as a
browser that opened by itself to say a name, and the name was gone as soon as the tab was. The agent's avatar, which
people pick in the app (form, color, eyes, accessory), showed nowhere on its own computer.

## Decision

1. **The wallpaper is the agent's own** (`wallpaperSvg`, `apps/server/runner/desktop-wallpaper.ts`). Its bot, drawn
   by the same code as the apps' still avatar (`botDoAgente`, `kitFaceSpec`, `kitSvg` in `@talos/ui/brand`), stands
   large (420 px) on the identity's glass counter with its reflection in it; the stage is lit in the bot's own color
   (a crown of light from above, an aura from where it stands, rings of a halo, a grid of dots fading out from it);
   over it whose computer this is: a line saying so ("ESSE É O COMPUTADOR DE", "THIS COMPUTER BELONGS TO"…, spaced
   capitals at 0.78) by a dot of the bot's color, the name (`desktopName`, Noto Sans Bold, the identity's #F4F6F2,
   88 px, smaller as it grows: `fitSize`) and below it `@handle · role` at 0.55. The counter's tone and the signature
   are the look's picture's, so the bottom below where windows end is the same on every desktop.
2. **An SVG drawn by xfdesktop**, where gdk-pixbuf's SVG loader is installed (`lookSvg`: `librsvg2-common`, which comes
   with the desktops' theme). The picture's signature is inside it as a `data:` address (librsvg always loads those;
   a file beside it needs a base the pixbuf loader doesn't give); the text in the desktop's own fonts (Noto Sans;
   Chinese, Japanese and Korean from `fonts-noto-cjk`). About 0.3 s to draw, once per start. Without the loader
   (Ubuntu 22.04's desktops, which get no Orchis), the picture as it was.
3. **What draws the bot reaches the computer** in the `agents` frame (`MachineAgent`): the look with its `shape`, the
   role (cut to `AGENT_ROLE_MAX`, 120) and `rightHand` (the team's right hand and its seats are the Doug, whatever
   their name). Optional fields: an older runner drops them. A new role is news to the computer as a new name is
   (`machineRelevant` in `updateAgent`), and a new look already was.
4. **A new name, handle, look, role or language is a new look.** The wallpaper is one of the look's files, so its
   marker changes and a running desktop takes it in place (ADR 0058 §15, a running desktop): `serve` in
   `desktop-session.ts` keeps each agent's bot and language and marks the look due when they change. `LOOK_VERSION` went to 11.
5. **Chrome on the desktop opens on Chrome's own new tab** (`chrome://newtab/`), not the start page: the wallpaper
   names the agent. A headless Chrome, which people only see through its live view, keeps the start page
   (`blankPage` in `apps/server/runner/browser.ts`). A page to open again (a move, a restart) still wins; the new
   tab is one of the pages the allowlist lets by (`isStartPage`), as before.
6. **Its words are in the agent's responsible person's language**, the `locale` the `agents` frame already carries
   for the start page (protocol 33; English when none). The line is `WALLPAPER_WORDS` in
   `apps/server/runner/page-words.ts`, one per app language, worded to stand above a name: where the language can't
   put the name after it ("このコンピューターの持ち主", "WŁAŚCICIEL TEGO KOMPUTERA"), it says "the owner of this
   computer". Changing the app's language already tells the computers (`setMyLocale`), and a new language is a new
   look like a new name (§4).

## Consequences

- The clock, the date and the exit IP of the start page don't show on the desktop's Chrome; a headless Chrome's
  start page keeps them.
- An agent with a real photo still gets its drawn bot: the photo isn't on the computer.
- The SVG is about 140 KB per agent (the signature's picture in base64), written once per look.
