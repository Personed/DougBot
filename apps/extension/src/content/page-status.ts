/**
 * In-page top-layer notch (status, Parar and approvals) and green edge glow for tabs controlled by TALOS agents.
 *
 * Design principles:
 * - Closed Shadow Root on a `popover="manual"` host (top layer, no `id` attribute) so page CSS and
 *   stacking contexts cannot cover or restyle it.
 * - Edge vignette lives in a separate non-top-layer fixed element (`pointer-events: none`) so
 *   password manager autofill menus remain accessible above it.
 * - System font stack only so a page's `@font-face` rules cannot hijack typography.
 * - Self-healing via `MutationObserver`, `toggle`, and `fullscreenchange` (rate-limited to 10/sec).
 * - Only `event.isTrusted` clicks on Aprovar / Não / Parar are forwarded to the service worker.
 * - Foreign extension iframes (e.g. password-manager popups) are gently hidden ONLY while an agent
 *   is actively executing steps, and immediately restored whenever waiting for user approval or idle.
 */

// The logo drawn by the app icons' drawer (docs/adr/doug-0010-doug-app-icons.md), never a hand-made copy of it.
import { DOUG_LOGO_SVG } from "../../../../packages/ui/src/brand/doug-logo.gen";

type PageStatusPayload =
  | { __talosPageStatus: 1; mode: "working"; agentName: string; statusText?: string; stopText?: string }
  | {
      __talosPageStatus: 1;
      mode: "approval";
      agentName: string;
      label: string;
      approveText: string;
      declineText: string;
    }
  | { __talosPageStatus: 1; mode: "cursor"; x: number; y: number; label: string; press?: boolean }
  | { __talosPageStatus: 1; mode: "clear" };

(() => {
  const g = window as unknown as { __talosPageStatusInstalled?: boolean };
  if (g.__talosPageStatusInstalled) return;
  g.__talosPageStatusInstalled = true;

  const SELF_ORIGIN = chrome.runtime.getURL("");
  const FOREIGN_FRAME_SELECTOR = 'iframe[src^="chrome-extension://"]';

  let currentMode: "idle" | "working" | "approval" = "idle";
  let host: HTMLDivElement | null = null;
  let vignette: HTMLDivElement | null = null;
  let glow: HTMLDivElement | null = null;
  let shadow: ShadowRoot | null = null;
  let observer: MutationObserver | null = null;
  let evictObserver: MutationObserver | null = null;
  let healTimestamps: number[] = [];
  let hiddenFrames = new Map<HTMLIFrameElement, string>();

  const SYSTEM_FONT = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

  // TALOS's green (`--db-verde`, packages/ui/src/styles/talos-tokens.css): the notch and the glow say "an agent is
  // here" in the product's own color. The notch is always dark, like the hardware it borrows its shape from.
  const GREEN = "217, 119, 6";

  const CSS_TEXT = `
    :host {
      all: initial;
      font-family: ${SYSTEM_FONT};
    }
    *, *::before, *::after {
      box-sizing: border-box;
      font-family: ${SYSTEM_FONT};
    }
    .wrap {
      position: fixed;
      top: 0;
      left: 50%;
      transform: translateX(-50%);
      z-index: 2147483647;
      pointer-events: auto;
      max-width: calc(100vw - 24px);
      animation: db-in 160ms ease-out both;
    }
    /* It appears in place, never sliding: on every page the agent opens it would drop again. */
    @keyframes db-in {
      from { opacity: 0; }
      to { opacity: 1; }
    }
    .notch {
      display: flex;
      flex-direction: column;
      min-width: 300px;
      max-width: 440px;
      padding: 8px 8px 8px 16px;
      border-radius: 0 0 22px 22px;
      background: #0a0a0a;
      color: #f4f4f5;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-top: 0;
      box-shadow:
        0 10px 30px rgba(0, 0, 0, 0.35),
        0 8px 40px rgba(${GREEN}, 0.35),
        inset 0 -1px 0 rgba(${GREEN}, 0.22);
      user-select: none;
    }
    .row {
      display: flex;
      align-items: center;
      gap: 10px;
      min-height: 32px;
    }
    .mark {
      flex: none;
      width: 22px;
      height: 22px;
      border-radius: 7px;
      overflow: hidden;
      box-shadow: 0 0 12px rgba(${GREEN}, 0.55);
    }
    .mark svg { display: block; width: 100%; height: 100%; }
    .brand {
      flex: none;
      font-size: 13px;
      font-weight: 700;
      color: #ffffff;
    }
    .status {
      flex: 1 1 auto;
      min-width: 0;
      font-size: 13px;
      line-height: 1.3;
      color: #a1a1aa;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .dot {
      flex: none;
      width: 7px;
      height: 7px;
      border-radius: 999px;
      background: rgb(${GREEN});
      box-shadow: 0 0 0 0 rgba(${GREEN}, 0.6);
      animation: db-pulse 1.4s ease-out infinite;
    }
    /* The agent at work: a ring that grows from the dot and fades, the notch itself still. */
    @keyframes db-pulse {
      from { box-shadow: 0 0 0 0 rgba(${GREEN}, 0.6); }
      to { box-shadow: 0 0 0 8px rgba(${GREEN}, 0); }
    }
    .ask {
      margin: 10px 8px 4px 0;
      font-size: 14px;
      line-height: 1.45;
      color: #f4f4f5;
      word-break: break-word;
    }
    .actions {
      display: flex;
      justify-content: flex-end;
      gap: 8px;
      margin: 8px 0 0;
    }
    button {
      appearance: none;
      border: 0;
      height: 32px;
      padding: 0 14px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 120ms ease, box-shadow 120ms ease;
    }
    .btn-primary {
      background: linear-gradient(180deg, #f59e0b, #d97706 55%, #b45309);
      color: #0a0a0a;
      box-shadow: 0 0 16px rgba(${GREEN}, 0.4);
    }
    .btn-primary:hover { box-shadow: 0 0 22px rgba(${GREEN}, 0.6); }
    .btn-secondary {
      background: rgba(255, 255, 255, 0.1);
      color: #f4f4f5;
    }
    .btn-secondary:hover { background: rgba(255, 255, 255, 0.17); }
    .btn-stop {
      flex: none;
      height: 28px;
      padding: 0 12px;
    }
    button:focus-visible {
      outline: 2px solid rgb(${GREEN});
      outline-offset: 2px;
    }
    @media (prefers-reduced-motion: reduce) {
      .wrap, .dot { animation: none; }
    }
  `;

  function showTopLayer(el: HTMLElement) {
    try {
      const p = el as HTMLElement & { showPopover?: () => void };
      p.showPopover?.();
    } catch {
      // Already open or popover unsupported; fixed positioning still keeps it visible.
    }
  }

  function ensureMounted() {
    const parent = document.documentElement || document.body;
    if (!parent) return;

    if (!vignette) {
      vignette = document.createElement("div");
      vignette.style.cssText =
        "all: initial !important; position: fixed !important; inset: 0 !important; z-index: 2147483640 !important; pointer-events: none !important;";
    }
    if (!vignette.isConnected) parent.appendChild(vignette);

    if (!host) {
      host = document.createElement("div");
      host.setAttribute("popover", "manual");
      host.style.cssText =
        "all: initial !important; position: fixed !important; inset: 0 !important; width: 0 !important; height: 0 !important; overflow: visible !important; border: 0 !important; padding: 0 !important; margin: 0 !important; background: transparent !important; pointer-events: none !important; z-index: 2147483647 !important;";
      shadow = host.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = CSS_TEXT;
      shadow.appendChild(style);
      host.addEventListener("toggle", () => {
        if (currentMode !== "idle" && host) scheduleHeal();
      });
    }
    if (!host.isConnected) parent.appendChild(host);
    showTopLayer(host);

    if (!observer) {
      observer = new MutationObserver(() => {
        if (currentMode !== "idle" && (!host?.isConnected || !vignette?.isConnected)) {
          scheduleHeal();
        }
      });
      observer.observe(parent, { childList: true });
      document.addEventListener("fullscreenchange", onFullscreenChange);
    }
  }

  function onFullscreenChange() {
    if (currentMode !== "idle") scheduleHeal();
  }

  function scheduleHeal() {
    const now = Date.now();
    healTimestamps = healTimestamps.filter((t) => now - t < 1_000);
    if (healTimestamps.length >= 10) return;
    healTimestamps.push(now);
    queueMicrotask(() => {
      if (currentMode !== "idle") ensureMounted();
    });
  }

  // The glow is drawn inside the vignette's own closed shadow root: the host's `all: initial !important` keeps a
  // page's CSS off it, and would also beat any inline `box-shadow` or animation set on the host itself.
  const GLOW_CSS = `
    .glow {
      position: fixed;
      inset: 0;
      pointer-events: none;
      transition: box-shadow 180ms ease;
      animation: db-glow 1.8s ease-in-out infinite alternate;
    }
    .glow--working {
      box-shadow:
        inset 0 0 0 1.5px rgba(${GREEN}, 0.8),
        inset 0 0 34px rgba(${GREEN}, 0.45),
        inset 0 0 120px rgba(${GREEN}, 0.18);
    }
    .glow--approval {
      animation-duration: 0.9s;
      box-shadow:
        inset 0 0 0 2px rgba(${GREEN}, 0.95),
        inset 0 0 44px rgba(${GREEN}, 0.55),
        inset 0 0 150px rgba(${GREEN}, 0.24);
    }
    /* Pixels along the edges, over the glow: square dots of the Doug green, in steps that thin out inward. */
    .glow--working::after,
    .glow--approval::after {
      content: "";
      position: absolute;
      inset: 0;
      background: repeating-conic-gradient(rgba(${GREEN}, 0.6) 0 25%, transparent 0 50%) 0 0 / 8px 8px;
      --edge-steps: #000 0 4px, rgba(0, 0, 0, 0.5) 4px 8px, rgba(0, 0, 0, 0.2) 8px 12px, transparent 12px;
      -webkit-mask-image:
        linear-gradient(to right, var(--edge-steps)),
        linear-gradient(to left, var(--edge-steps)),
        linear-gradient(to bottom, var(--edge-steps)),
        linear-gradient(to top, var(--edge-steps));
      mask-image:
        linear-gradient(to right, var(--edge-steps)),
        linear-gradient(to left, var(--edge-steps)),
        linear-gradient(to bottom, var(--edge-steps)),
        linear-gradient(to top, var(--edge-steps));
    }
    @keyframes db-glow {
      from { opacity: 0.6; }
      to { opacity: 1; }
    }
    @media (prefers-reduced-motion: reduce) {
      .glow { animation: none; }
    }
  `;

  function setVignetteTone(tone: "working" | "approval" | "none") {
    if (!vignette) return;
    if (!glow) {
      const root = vignette.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = GLOW_CSS;
      glow = document.createElement("div");
      root.append(style, glow);
    }
    glow.className = tone === "none" ? "" : `glow glow--${tone}`;
  }

  function evictForeignFrames() {
    const frames = document.querySelectorAll<HTMLIFrameElement>(FOREIGN_FRAME_SELECTOR);
    for (const frame of frames) {
      const src = frame.getAttribute("src") ?? "";
      if (!src || src.startsWith(SELF_ORIGIN)) continue;
      if (!hiddenFrames.has(frame)) {
        hiddenFrames.set(frame, frame.style.display);
        frame.style.setProperty("display", "none", "important");
      }
    }
    if (!evictObserver && document.documentElement) {
      evictObserver = new MutationObserver(() => {
        if (currentMode === "working") evictForeignFrames();
      });
      evictObserver.observe(document.documentElement, { childList: true, subtree: true });
    }
  }

  function restoreForeignFrames() {
    evictObserver?.disconnect();
    evictObserver = null;
    for (const [frame, prevDisplay] of hiddenFrames) {
      if (prevDisplay) frame.style.display = prevDisplay;
      else frame.style.removeProperty("display");
    }
    hiddenFrames = new Map();
  }

  function clearContent() {
    if (!shadow) return;
    const prev = shadow.querySelector(".wrap");
    if (prev) prev.remove();
  }

  const send = (reply: { approved: boolean } | { stop: true }) => {
    void chrome.runtime.sendMessage({ __talosPageStatusReply: 1, ...reply }).catch(() => undefined);
  };

  /** A button that answers only to the person's own click. */
  function button(className: string, text: string, onClick: () => void) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = className;
    btn.textContent = text;
    btn.addEventListener("click", (ev) => {
      if (!ev.isTrusted) return;
      ev.preventDefault();
      ev.stopPropagation();
      onClick();
    });
    return btn;
  }

  /** The TALOS mark: the official logo (the app icon's own drawing), inline so a page's CSS and network can't touch it. */
  function mark() {
    const box = document.createElement("span");
    box.className = "mark";
    box.innerHTML = DOUG_LOGO_SVG;
    return box;
  }

  /** The notch's top line: the mark, TALOS, a breathing dot and what is happening, then one control. */
  /** The mark, a bold name (the agent's while it works, else TALOS), the dot and the words. */
  function topRow(status: string, control?: HTMLElement, name = "TALOS") {
    const row = document.createElement("div");
    row.className = "row";
    const brand = document.createElement("span");
    brand.className = "brand";
    brand.textContent = name;
    const dot = document.createElement("span");
    dot.className = "dot";
    const text = document.createElement("span");
    text.className = "status";
    text.textContent = status;
    row.append(mark(), brand, dot, text);
    if (control) row.appendChild(control);
    return row;
  }

  function mountNotch(notch: HTMLElement) {
    if (!shadow) return;
    clearContent();
    const wrap = document.createElement("div");
    wrap.className = "wrap";
    wrap.appendChild(notch);
    shadow.appendChild(wrap);
  }

  function renderWorking(agentName: string, statusText: string, stopText: string) {
    // Each step says it again: the notch already up keeps its place and only its words change, so it doesn't blink.
    const up = currentMode === "working" ? shadow?.querySelector<HTMLElement>(".wrap .notch[role=status]") : null;
    if (up) {
      const words = up.querySelector(".status");
      if (words && words.textContent !== statusText) words.textContent = statusText;
      up.setAttribute("aria-label", `TALOS · ${agentName}`);
      return;
    }
    currentMode = "working";
    showDougIcon(false);
    ensureMounted();
    setVignetteTone("working");
    evictForeignFrames();
    const notch = document.createElement("div");
    notch.className = "notch";
    notch.setAttribute("role", "status");
    notch.setAttribute("aria-label", `TALOS · ${agentName}`);
    notch.appendChild(
      topRow(
        statusText,
        button("btn-secondary btn-stop", stopText, () => send({ stop: true })),
        agentName,
      ),
    );
    mountNotch(notch);
  }

  function renderApproval(agentName: string, label: string, approveText: string, declineText: string) {
    currentMode = "approval";
    showDougIcon(true);
    restoreForeignFrames();
    ensureMounted();
    setVignetteTone("approval");
    const notch = document.createElement("div");
    notch.className = "notch";
    notch.setAttribute("role", "dialog");
    notch.setAttribute("aria-label", `TALOS · ${agentName}`);
    const ask = document.createElement("p");
    ask.className = "ask";
    ask.textContent = label;
    const actions = document.createElement("div");
    actions.className = "actions";
    actions.append(
      button("btn-secondary", declineText, () => send({ approved: false })),
      button("btn-primary", approveText, () => send({ approved: true })),
    );
    notch.append(topRow(agentName), ask, actions);
    notch.style.paddingRight = "16px";
    notch.style.paddingBottom = "14px";
    mountNotch(notch);
  }

  // ── The tab's own icon: the Doug while an agent has this tab, with a dot while it waits on the person ──────────────
  // Chrome lets an extension draw nothing in the tab strip (a group has only a name and one of nine colours), so the
  // page's icon says it (docs/adr/doug-0079-person-browser.md). The site's icons are put aside and come back as they
  // were; one the site adds meanwhile waits with them.
  const siteIcons: { link: HTMLLinkElement; parent: Node; next: Node | null }[] = [];
  let dougIcon: HTMLLinkElement | null = null;
  let iconWatch: MutationObserver | null = null;

  function dougIconHref(waiting: boolean): string {
    const logo = DOUG_LOGO_SVG.replace(/ width="\d+" height="\d+"/, ' width="64" height="64"');
    const dot = waiting
      ? '<circle cx="46" cy="18" r="18" fill="#0a0a0a"/><circle cx="46" cy="18" r="11" fill="#c5ff52"/>'
      : "";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">${logo}${dot}</svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
  }

  function putSiteIconsAside() {
    for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel~="icon" i]')) {
      if (link === dougIcon || !link.parentNode) continue;
      siteIcons.push({ link, parent: link.parentNode, next: link.nextSibling });
      link.remove();
    }
  }

  function showDougIcon(waiting: boolean) {
    const head = document.head;
    if (!head) return;
    if (!dougIcon) {
      putSiteIconsAside();
      dougIcon = document.createElement("link");
      dougIcon.rel = "icon";
      dougIcon.type = "image/svg+xml";
      iconWatch = new MutationObserver(() => {
        putSiteIconsAside();
        if (dougIcon && !dougIcon.isConnected) document.head?.appendChild(dougIcon);
      });
      iconWatch.observe(head, { childList: true });
    }
    const href = dougIconHref(waiting);
    if (dougIcon.getAttribute("href") !== href) dougIcon.setAttribute("href", href);
    if (!dougIcon.isConnected) head.appendChild(dougIcon);
  }

  function restoreSiteIcons() {
    iconWatch?.disconnect();
    iconWatch = null;
    if (!dougIcon) return;
    dougIcon.remove();
    dougIcon = null;
    for (const { link, parent, next } of siteIcons.splice(0)) {
      if (next && next.parentNode === parent) parent.insertBefore(link, next);
      else parent.appendChild(link);
    }
  }

  function unmount() {
    restoreSiteIcons();
    currentMode = "idle";
    restoreForeignFrames();
    observer?.disconnect();
    observer = null;
    document.removeEventListener("fullscreenchange", onFullscreenChange);
    clearContent();
    host?.remove();
    host = null;
    shadow = null;
    glow = null;
    vignette?.remove();
    vignette = null;
  }

  // ── The agent's cursor: a Doug-green arrow with what it is doing, gliding to each point before the click lands ──
  // Its own top-layer host, closed and click-through, so the page can't restyle it and the click goes to the page.
  let cursorHost: HTMLElement | null = null;
  let cursorBox: HTMLElement | null = null;
  let cursorWords: HTMLElement | null = null;
  let cursorFade: ReturnType<typeof setTimeout> | undefined;
  let cursorTap: ReturnType<typeof setTimeout> | undefined;

  function showCursor(x: number, y: number, label: string, press: boolean) {
    if (!cursorHost?.isConnected) {
      cursorHost = document.createElement("talos-cursor");
      cursorHost.setAttribute("popover", "manual");
      cursorHost.style.cssText =
        "all:initial;position:fixed;inset:0;width:100vw;height:100vh;margin:0;padding:0;border:0;background:transparent;overflow:visible;pointer-events:none;z-index:2147483647;";
      const root = cursorHost.attachShadow({ mode: "closed" });
      const style = document.createElement("style");
      style.textContent = `
        .c { position: fixed; left: 0; top: 0; display: flex; align-items: flex-start; gap: 2px; opacity: 0;
          transition: transform 0.16s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.12s ease; will-change: transform; }
        .c::before { content: ""; position: absolute; left: -10px; top: -9px; width: 28px; height: 28px; border-radius: 50%;
          border: 2px solid rgb(${GREEN}); opacity: 0; transform: scale(0.3); pointer-events: none; }
        .c.tap::before { animation: tap 0.32s ease-out; }
        @keyframes tap { 0% { opacity: 0.9; transform: scale(0.3); } 100% { opacity: 0; transform: scale(1.2); } }
        .c.on { opacity: 1; }
        .c svg { width: 34px; height: 34px; filter: drop-shadow(0 2px 4px rgba(0,0,0,0.35)); }
        .w { margin-top: 24px; margin-left: -6px; padding: 5px 10px; border-radius: 999px; background: #0d0e0c; color: #fff;
          font: 600 12px/16px system-ui, -apple-system, "Segoe UI", sans-serif; white-space: nowrap;
          box-shadow: 0 0 0 1px rgba(${GREEN}, 0.55), 0 4px 14px rgba(0,0,0,0.3); }
        @media (prefers-reduced-motion: reduce) { .c { transition: opacity 0.12s ease; } .c.tap::before { animation: none; } }
      `;
      cursorBox = document.createElement("div");
      cursorBox.className = "c";
      cursorBox.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3l15 7.2-6.4 1.9L9.8 18.6Z" fill="rgb(${GREEN})" stroke="#0d0e0c" stroke-width="1.6" stroke-linejoin="round"/></svg>`;
      cursorWords = document.createElement("span");
      cursorWords.className = "w";
      cursorBox.append(cursorWords);
      root.append(style, cursorBox);
      document.documentElement.append(cursorHost);
      cursorBox.style.transform = `translate(${Math.round(window.innerWidth / 2)}px, ${Math.round(window.innerHeight / 2)}px)`;
    }
    try {
      cursorHost.showPopover?.();
    } catch {
      // Already shown.
    }
    if (cursorWords) cursorWords.textContent = label;
    const box = cursorBox;
    if (!box) return;
    // The tip of the arrow on the point.
    requestAnimationFrame(() => {
      box.classList.add("on");
      box.style.transform = `translate(${Math.round(x - 4)}px, ${Math.round(y - 3)}px)`;
    });
    // A ring where the click lands, as the glide ends: the moment the agent really presses there.
    if (press) {
      clearTimeout(cursorTap);
      cursorTap = setTimeout(() => {
        box.classList.remove("tap");
        void box.offsetWidth;
        box.classList.add("tap");
      }, 160);
    }
    clearTimeout(cursorFade);
    cursorFade = setTimeout(() => box.classList.remove("on"), 5000);
  }

  function hideCursor() {
    clearTimeout(cursorFade);
    clearTimeout(cursorTap);
    cursorHost?.remove();
    cursorHost = null;
    cursorBox = null;
    cursorWords = null;
  }

  chrome.runtime.onMessage.addListener((raw) => {
    if (!raw || typeof raw !== "object") return;
    const msg = raw as Partial<PageStatusPayload>;
    if (msg.__talosPageStatus !== 1) return;
    if (msg.mode === "working" && typeof msg.agentName === "string") {
      renderWorking(
        msg.agentName,
        typeof msg.statusText === "string" ? msg.statusText : msg.agentName,
        typeof msg.stopText === "string" ? msg.stopText : "Stop",
      );
    } else if (msg.mode === "approval" && typeof msg.agentName === "string" && typeof msg.label === "string") {
      renderApproval(
        msg.agentName,
        msg.label,
        typeof msg.approveText === "string" ? msg.approveText : "Approve",
        typeof msg.declineText === "string" ? msg.declineText : "No",
      );
    } else if (
      msg.mode === "cursor" &&
      typeof msg.x === "number" &&
      typeof msg.y === "number" &&
      typeof msg.label === "string"
    ) {
      showCursor(msg.x, msg.y, msg.label.slice(0, 60), msg.press === true);
    } else if (msg.mode === "clear") {
      hideCursor();
      unmount();
    }
  });
})();
