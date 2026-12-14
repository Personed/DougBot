/**
 * On-demand visual annotation overlay injected in `world: "ISOLATED"` via `chrome.scripting.executeScript`
 * (docs/adr/doug-0087-browser-annotation-mode.md).
 *
 * Completely self-contained (no outer runtime references) so Chrome can serialize `installAnnotator.toString()`
 * directly. Renders everything inside a Shadow DOM (`#__talos_annotate_root__`) with `all: initial` to avoid
 * colliding with the host page's CSS. Never collects `.value` of password or sensitive inputs.
 */
export interface AnnotatorLabels {
  banner: string;
  done: string;
  clear: string;
  exit: string;
  notePlaceholder: string;
  save: string;
  remove: string;
  limitReached: string;
}

export interface AnnotatorOptions {
  maxPins: number;
  labels: AnnotatorLabels;
  /** The DougBot logo's SVG (`DOUG_LOGO_SVG`), passed in since this function runs with nothing of the extension's. */
  logoSvg?: string;
}

export interface RawAnnotationPin {
  index: number;
  note: string;
  tag: string;
  id?: string;
  classes?: string[];
  role?: string;
  accessibleName?: string;
  dataTestId?: string;
  selector: string;
  ancestorChain?: string[];
  text?: string;
  outerHtmlSnippet?: string;
  rect: { x: number; y: number; width: number; height: number };
  styles?: Record<string, string>;
}

export function installAnnotator(opts: AnnotatorOptions): { ok: true } {
  const HOST_ID = "__talos_annotate_root__";
  const MSG_TAG = "__talosAnnotate";
  const win = window as unknown as {
    __talosAnnotator?: { destroy: () => void };
  };
  if (win.__talosAnnotator) {
    win.__talosAnnotator.destroy();
  }

  const maxPins = Math.min(10, Math.max(1, opts.maxPins || 10));
  const labels = opts.labels;

  const isSensitiveInput = (el: Element): boolean => {
    const tag = el.localName;
    if (tag !== "input" && tag !== "textarea") return false;
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (type === "password" || type === "hidden") return true;
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    if (ac.includes("password") || ac.includes("cc-") || ac.includes("one-time-code")) return true;
    const name = `${el.getAttribute("name") || ""} ${el.getAttribute("id") || ""}`.toLowerCase();
    return /\b(pass(word|wd)?|secret|token|api[_-]?key|cvv|cvc|card|credit|ssn|cpf|pin)\b/.test(name);
  };

  const escapeCss = (value: string): string => {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
    return value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  };

  const buildSelector = (el: Element): string => {
    const id = el.getAttribute("id")?.trim();
    if (id) {
      const sel = `#${escapeCss(id)}`;
      try {
        if (document.querySelectorAll(sel).length === 1) return sel.slice(0, 500);
      } catch {
        // fall through
      }
    }
    const testId = el.getAttribute("data-testid")?.trim();
    if (testId) {
      const sel = `[data-testid="${testId.replace(/"/g, '\\"')}"]`;
      try {
        if (document.querySelectorAll(sel).length === 1) return sel.slice(0, 500);
      } catch {
        // fall through
      }
    }
    const parts: string[] = [];
    let cur: Element | null = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth++ < 8) {
      const tag = cur.localName;
      if (tag === "html" || tag === "body") {
        parts.unshift(tag);
        break;
      }
      const cid = cur.getAttribute("id")?.trim();
      if (cid) {
        parts.unshift(`#${escapeCss(cid)}`);
        break;
      }
      let seg = tag;
      const cls = Array.from(cur.classList)
        .filter((c) => c && !c.startsWith("__") && c.length <= 40)
        .slice(0, 2);
      if (cls.length > 0) seg += cls.map((c) => `.${escapeCss(c)}`).join("");
      const parent: Element | null = cur.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((ch) => ch.localName === tag);
        if (sameTag.length > 1) {
          const pos = sameTag.indexOf(cur) + 1;
          seg += `:nth-of-type(${pos})`;
        }
      }
      parts.unshift(seg);
      const joined = parts.join(" > ");
      try {
        if (document.querySelectorAll(joined).length === 1) return joined.slice(0, 500);
      } catch {
        // continue climbing
      }
      cur = parent;
    }
    return parts.join(" > ").slice(0, 500) || el.localName;
  };

  const buildAncestors = (el: Element): string[] => {
    const chain: string[] = [];
    let cur = el.parentElement;
    let depth = 0;
    while (cur && depth++ < 10) {
      if (cur.localName === "html") break;
      const id = cur.getAttribute("id")?.trim();
      const cls = Array.from(cur.classList)
        .filter((c) => c && c.length <= 32)
        .slice(0, 2);
      let label = cur.localName;
      if (id) label += `#${id.slice(0, 40)}`;
      else if (cls.length > 0) label += `.${cls.join(".")}`;
      chain.unshift(label.slice(0, 160));
      if (cur.localName === "body") break;
      cur = cur.parentElement;
    }
    return chain;
  };

  const accessibleNameOf = (el: Element): string | undefined => {
    const aria = el.getAttribute("aria-label")?.trim();
    if (aria) return aria.slice(0, 300);
    const labelledBy = el.getAttribute("aria-labelledby")?.trim();
    if (labelledBy) {
      const text = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent?.trim() || "")
        .filter(Boolean)
        .join(" ")
        .trim();
      if (text) return text.slice(0, 300);
    }
    const id = el.getAttribute("id")?.trim();
    if (id) {
      const label = document.querySelector(`label[for="${escapeCss(id)}"]`);
      const text = label?.textContent?.trim();
      if (text) return text.slice(0, 300);
    }
    const alt = el.getAttribute("alt")?.trim() || el.getAttribute("title")?.trim();
    if (alt) return alt.slice(0, 300);
    const placeholder = el.getAttribute("placeholder")?.trim();
    if (placeholder) return placeholder.slice(0, 300);
    return undefined;
  };

  const sanitizeHtml = (el: Element): string | undefined => {
    try {
      const clone = el.cloneNode(false) as Element;
      for (const attr of Array.from(clone.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith("on")) clone.removeAttribute(attr.name);
        if (name === "value" && (clone.localName === "input" || clone.localName === "textarea")) {
          clone.setAttribute("value", "[redacted]");
        }
      }
      if (!isSensitiveInput(el) && el.localName !== "input" && el.localName !== "textarea") {
        const inner = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 180);
        if (inner) clone.textContent = inner;
      }
      return clone.outerHTML.slice(0, 1200);
    } catch {
      return undefined;
    }
  };

  const readRect = (el: Element): { x: number; y: number; width: number; height: number } => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left * 10) / 10,
      y: Math.round(r.top * 10) / 10,
      width: Math.round(r.width * 10) / 10,
      height: Math.round(r.height * 10) / 10,
    };
  };

  const readStyles = (el: Element): Record<string, string> | undefined => {
    try {
      const cs = getComputedStyle(el);
      const keys = [
        "color",
        "backgroundColor",
        "fontSize",
        "fontFamily",
        "display",
        "position",
        "padding",
        "margin",
        "borderRadius",
      ] as const;
      const out: Record<string, string> = {};
      let any = false;
      for (const k of keys) {
        const v = cs[k]?.trim();
        if (v && v !== "none" && v !== "0px" && v !== "rgba(0, 0, 0, 0)" && v !== "normal") {
          out[k] = v.slice(0, 160);
          any = true;
        }
      }
      return any ? out : undefined;
    } catch {
      return undefined;
    }
  };

  const extractPin = (el: Element, index: number): RawAnnotationPin => {
    const tag = el.localName.toLowerCase().slice(0, 64);
    const id = el.getAttribute("id")?.trim().slice(0, 200) || undefined;
    const classes = Array.from(el.classList)
      .filter(Boolean)
      .slice(0, 20)
      .map((c) => c.slice(0, 120));
    const role = el.getAttribute("role")?.trim().slice(0, 64) || undefined;
    const accessibleName = accessibleNameOf(el);
    const dataTestId =
      (el.getAttribute("data-testid") || el.getAttribute("data-test-id") || el.getAttribute("data-cy"))
        ?.trim()
        .slice(0, 200) || undefined;
    const selector = buildSelector(el);
    const ancestorChain = buildAncestors(el);
    let text: string | undefined;
    if (!isSensitiveInput(el) && tag !== "input" && tag !== "textarea") {
      const raw = ((el as HTMLElement).innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim();
      if (raw) text = raw.slice(0, 500);
    }
    const outerHtmlSnippet = sanitizeHtml(el);
    const rect = readRect(el);
    const styles = readStyles(el);
    return {
      index,
      note: "",
      tag,
      ...(id ? { id } : {}),
      ...(classes.length > 0 ? { classes } : {}),
      ...(role ? { role } : {}),
      ...(accessibleName ? { accessibleName } : {}),
      ...(dataTestId ? { dataTestId } : {}),
      selector,
      ...(ancestorChain.length > 0 ? { ancestorChain } : {}),
      ...(text ? { text } : {}),
      ...(outerHtmlSnippet ? { outerHtmlSnippet } : {}),
      rect,
      ...(styles ? { styles } : {}),
    };
  };

  const viewportNow = () => ({
    width: Math.max(1, Math.round(window.innerWidth || document.documentElement.clientWidth || 1)),
    height: Math.max(1, Math.round(window.innerHeight || document.documentElement.clientHeight || 1)),
    dpr: Math.round((window.devicePixelRatio || 1) * 100) / 100,
  });

  // ── Top-layer Shadow DOM + non-top-layer edge vignette ────────────────────────────────────────────────────────────

  const vignette = document.createElement("div");
  vignette.style.cssText =
    "all: initial !important; position: fixed !important; inset: 0 !important; z-index: 2147483640 !important; pointer-events: none !important; box-shadow: inset 0 0 0 2px rgba(156, 250, 5, 0.6), inset 0 0 24px rgba(156, 250, 5, 0.18) !important; transition: opacity 160ms ease !important;";

  const host = document.createElement("div");
  host.id = HOST_ID;
  host.setAttribute("popover", "manual");
  host.style.cssText =
    "all: initial !important; position: fixed !important; inset: 0 !important; width: 0 !important; height: 0 !important; overflow: visible !important; border: 0 !important; padding: 0 !important; margin: 0 !important; background: transparent !important; z-index: 2147483647 !important; pointer-events: none !important;";
  const shadow = host.attachShadow({ mode: "closed" });

  const style = document.createElement("style");
  style.textContent = `
    :host {
      all: initial;
      color-scheme: light dark;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }
    *, *::before, *::after {
      box-sizing: border-box;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }
    .layer { position: fixed; inset: 0; pointer-events: none; }
    .layer.is-hidden { display: none !important; }
    @keyframes db-pop-in {
      from { opacity: 0; transform: translate(-50%, -6px) scale(0.98); }
      to { opacity: 1; transform: translate(-50%, 0) scale(1); }
    }
    @keyframes db-card-in {
      from { opacity: 0; transform: translateY(-4px) scale(0.98); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }
    @media (prefers-reduced-motion: reduce) {
      .hud, .popover { animation: none !important; }
    }
    /* DougBot's look, as its notch on a page an agent works on (content/page-status.ts): always dark like the hardware
       it borrows its shape from, DougBot's green (--db-verde) for what is marked, its logo on the bar. */
    .hover-box {
      position: fixed;
      border: 2px solid rgb(156, 250, 5);
      background: rgba(156, 250, 5, 0.1);
      border-radius: 6px;
      box-shadow: 0 0 0 1px rgba(10, 10, 10, 0.35), 0 0 16px rgba(156, 250, 5, 0.35);
      pointer-events: none;
      display: none;
      transition: transform 40ms linear;
    }
    .hover-tag {
      position: fixed;
      background: #0a0a0a;
      color: #f4f4f5;
      border: 1px solid rgba(255, 255, 255, 0.08);
      font-size: 11px;
      line-height: 1.3;
      padding: 4px 8px;
      border-radius: 8px;
      white-space: nowrap;
      max-width: 280px;
      overflow: hidden;
      text-overflow: ellipsis;
      pointer-events: none;
      display: none;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.3), 0 0 14px rgba(156, 250, 5, 0.22);
    }
    .pin-rect {
      position: fixed;
      border: 2px solid rgb(156, 250, 5);
      background: rgba(156, 250, 5, 0.14);
      border-radius: 6px;
      box-shadow: 0 0 0 1px rgba(10, 10, 10, 0.35);
      pointer-events: none;
    }
    .pin-badge {
      position: fixed;
      min-width: 24px;
      height: 24px;
      padding: 0 6px;
      border-radius: 999px;
      background: linear-gradient(180deg, #c5ff52, #9cfa05 55%, #84e407);
      color: #0a0a0a;
      font-size: 12px;
      font-weight: 800;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 2px solid #0a0a0a;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.32), 0 0 14px rgba(156, 250, 5, 0.5);
      cursor: pointer;
      pointer-events: auto;
      transform: translate(-50%, -50%);
      user-select: none;
      transition: box-shadow 120ms ease, transform 120ms ease;
    }
    .pin-badge:hover {
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.32), 0 0 22px rgba(156, 250, 5, 0.75);
      transform: translate(-50%, -50%) scale(1.06);
    }
    .hud {
      position: fixed;
      top: 0;
      left: 50%;
      transform: translateX(-50%);
      display: inline-flex;
      align-items: center;
      gap: 8px;
      max-width: calc(100vw - 24px);
      padding: 8px 8px 8px 16px;
      background: #0a0a0a;
      color: #f4f4f5;
      border: 1px solid rgba(255, 255, 255, 0.08);
      border-top: 0;
      border-radius: 0 0 22px 22px;
      box-shadow:
        0 10px 30px rgba(0, 0, 0, 0.35),
        0 8px 40px rgba(156, 250, 5, 0.35),
        inset 0 -1px 0 rgba(156, 250, 5, 0.22);
      font-size: 13px;
      line-height: 1;
      pointer-events: auto;
      animation: db-pop-in 180ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
    }
    .hud__mark {
      flex: none;
      width: 22px;
      height: 22px;
      border-radius: 7px;
      overflow: hidden;
      box-shadow: 0 0 12px rgba(156, 250, 5, 0.55);
    }
    .hud__mark svg { display: block; width: 100%; height: 100%; }
    .hud__dot {
      flex: none;
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: rgb(156, 250, 5);
      box-shadow: 0 0 0 3px rgba(156, 250, 5, 0.24);
    }
    .hud__text { white-space: nowrap; font-weight: 600; margin-right: 4px; }
    .hud__btn {
      appearance: none;
      border: 0;
      border-radius: 999px;
      height: 32px;
      padding: 0 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      background: rgba(255, 255, 255, 0.1);
      color: #f4f4f5;
      transition: background-color 120ms ease, box-shadow 120ms ease;
    }
    .hud__btn:hover { background: rgba(255, 255, 255, 0.17); }
    .hud__btn--primary {
      background: linear-gradient(180deg, #c5ff52, #9cfa05 55%, #84e407);
      color: #0a0a0a;
      box-shadow: 0 0 16px rgba(156, 250, 5, 0.4);
    }
    .hud__btn--primary:hover {
      background: linear-gradient(180deg, #c5ff52, #9cfa05 55%, #84e407);
      box-shadow: 0 0 22px rgba(156, 250, 5, 0.6);
    }
    .hud__btn:disabled { opacity: 0.45; cursor: not-allowed; }
    .hud__btn:focus-visible, .popover__del:focus-visible {
      outline: 2px solid rgb(156, 250, 5);
      outline-offset: 2px;
    }
    .popover {
      position: fixed;
      width: 280px;
      background: #0a0a0a;
      color: #f4f4f5;
      border: 1px solid rgba(255, 255, 255, 0.1);
      border-radius: 16px;
      padding: 12px;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.4), 0 8px 32px rgba(156, 250, 5, 0.22);
      pointer-events: auto;
      display: none;
      flex-direction: column;
      gap: 8px;
      animation: db-card-in 150ms cubic-bezier(0.2, 0.8, 0.2, 1) both;
    }
    .popover.is-open { display: flex; }
    .popover__head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; color: #a1a1aa; }
    .popover__head strong { color: rgb(156, 250, 5); }
    .popover__sel { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; }
    .popover__input {
      width: 100%;
      height: 32px;
      border: 1px solid rgba(255, 255, 255, 0.14);
      background: rgba(255, 255, 255, 0.06);
      color: #f4f4f5;
      border-radius: 10px;
      padding: 0 10px;
      font-size: 13px;
      outline: none;
    }
    .popover__input:focus { border-color: rgb(156, 250, 5); box-shadow: 0 0 0 3px rgba(156, 250, 5, 0.18); }
    .popover__acts { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .popover__del {
      appearance: none; border: 0; background: transparent; color: #f87171;
      height: 32px; font-size: 13px; font-weight: 600; cursor: pointer; padding: 0 10px; border-radius: 999px;
    }
    .popover__del:hover { background: rgba(248, 113, 113, 0.14); }
  `;

  const layer = document.createElement("div");
  layer.className = "layer";

  const hoverBox = document.createElement("div");
  hoverBox.className = "hover-box";
  const hoverTag = document.createElement("div");
  hoverTag.className = "hover-tag";

  const pinsLayer = document.createElement("div");

  const hud = document.createElement("div");
  hud.className = "hud";
  // The DougBot logo where the bar starts (as on its notch); a green dot if the panel sent none.
  const hudDot = document.createElement("span");
  hudDot.className = "hud__dot";
  if (opts.logoSvg) {
    try {
      hudDot.innerHTML = opts.logoSvg;
      hudDot.className = "hud__mark";
    } catch {
      // A page that refuses markup (Trusted Types) keeps the dot.
    }
  }
  const hudText = document.createElement("span");
  hudText.className = "hud__text";
  const doneBtn = document.createElement("button");
  doneBtn.type = "button";
  doneBtn.className = "hud__btn hud__btn--primary";
  doneBtn.textContent = labels.done;
  const clearBtn = document.createElement("button");
  clearBtn.type = "button";
  clearBtn.className = "hud__btn";
  clearBtn.textContent = labels.clear;
  const exitBtn = document.createElement("button");
  exitBtn.type = "button";
  exitBtn.className = "hud__btn";
  exitBtn.textContent = labels.exit;
  hud.append(hudDot, hudText, doneBtn, clearBtn, exitBtn);

  const popover = document.createElement("div");
  popover.className = "popover";
  const popHead = document.createElement("div");
  popHead.className = "popover__head";
  const popTitle = document.createElement("strong");
  const popSel = document.createElement("span");
  popSel.className = "popover__sel";
  popHead.append(popTitle, popSel);
  const popInput = document.createElement("input");
  popInput.type = "text";
  popInput.className = "popover__input";
  popInput.placeholder = labels.notePlaceholder;
  popInput.maxLength = 1000;
  const popActs = document.createElement("div");
  popActs.className = "popover__acts";
  const popDel = document.createElement("button");
  popDel.type = "button";
  popDel.className = "popover__del";
  popDel.textContent = labels.remove;
  const popSave = document.createElement("button");
  popSave.type = "button";
  popSave.className = "hud__btn hud__btn--primary";
  popSave.textContent = labels.save;
  popActs.append(popDel, popSave);
  popover.append(popHead, popInput, popActs);

  layer.append(hoverBox, hoverTag, pinsLayer, hud, popover);
  shadow.append(style, layer);
  const rootParent = document.documentElement || document.body;
  rootParent.appendChild(vignette);
  rootParent.appendChild(host);
  try {
    (host as HTMLElement & { showPopover?: () => void }).showPopover?.();
  } catch {
    // Popover unsupported or already open; fixed positioning remains active.
  }

  interface LivePin {
    el: Element;
    data: RawAnnotationPin;
    rectEl: HTMLDivElement;
    badgeEl: HTMLButtonElement;
  }

  const pins: LivePin[] = [];
  let activePinIndex: number | null = null;
  let rafId = 0;

  const notify = (payload: Record<string, unknown>) => {
    try {
      void chrome.runtime.sendMessage({ [MSG_TAG]: 1, ...payload }).catch(() => undefined);
    } catch {
      // panel closed
    }
  };

  const snapshotPins = (): RawAnnotationPin[] =>
    pins.map((p, idx) => {
      p.data.index = idx + 1;
      if (p.el.isConnected) p.data.rect = readRect(p.el);
      return { ...p.data };
    });

  const updateHud = () => {
    hudText.textContent = `${labels.banner} · ${pins.length}/${maxPins}`;
    doneBtn.disabled = pins.length === 0;
    clearBtn.disabled = pins.length === 0;
  };

  const positionPopover = (pin: LivePin) => {
    const r = pin.data.rect;
    const vw = window.innerWidth || 800;
    const vh = window.innerHeight || 600;
    const popW = 272;
    const popH = 112;
    const left = Math.max(8, Math.min(vw - popW - 8, r.x));
    const top = r.y + r.height + 10 + popH <= vh ? r.y + r.height + 10 : Math.max(52, r.y - popH - 10);
    popover.style.left = `${left}px`;
    popover.style.top = `${top}px`;
  };

  const renderPins = () => {
    const vw = window.innerWidth || 800;
    const vh = window.innerHeight || 600;
    for (let i = 0; i < pins.length; i++) {
      const p = pins[i];
      if (!p) continue;
      p.data.index = i + 1;
      if (p.el.isConnected) p.data.rect = readRect(p.el);
      const r = p.data.rect;
      const visible = r.width > 0 && r.height > 0 && r.x + r.width > 0 && r.y + r.height > 0 && r.x < vw && r.y < vh;
      p.rectEl.style.display = visible ? "block" : "none";
      p.badgeEl.style.display = visible ? "inline-flex" : "none";
      if (visible) {
        p.rectEl.style.left = `${r.x}px`;
        p.rectEl.style.top = `${r.y}px`;
        p.rectEl.style.width = `${r.width}px`;
        p.rectEl.style.height = `${r.height}px`;
        p.badgeEl.style.left = `${Math.max(14, Math.min(vw - 14, r.x))}px`;
        p.badgeEl.style.top = `${Math.max(14, Math.min(vh - 14, r.y))}px`;
      }
      p.badgeEl.textContent = String(p.data.index);
      p.badgeEl.title = p.data.note ? `#${p.data.index}: ${p.data.note}` : `#${p.data.index} ${p.data.selector}`;
    }
    if (activePinIndex !== null) {
      const active = pins[activePinIndex - 1];
      if (active) positionPopover(active);
      else closePopover();
    }
    updateHud();
  };

  const scheduleRender = () => {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      renderPins();
    });
  };

  const closePopover = () => {
    activePinIndex = null;
    popover.classList.remove("is-open");
  };

  const openPopover = (index: number) => {
    const pin = pins[index - 1];
    if (!pin) return;
    activePinIndex = index;
    popTitle.textContent = `#${pin.data.index}`;
    popSel.textContent =
      pin.data.tag + (pin.data.id ? `#${pin.data.id}` : pin.data.classes?.[0] ? `.${pin.data.classes[0]}` : "");
    popInput.value = pin.data.note;
    positionPopover(pin);
    popover.classList.add("is-open");
    setTimeout(() => popInput.focus(), 0);
  };

  const savePopover = () => {
    if (activePinIndex === null) return;
    const pin = pins[activePinIndex - 1];
    if (!pin) return closePopover();
    const note = popInput.value.trim().slice(0, 1000);
    pin.data.note = note;
    closePopover();
    renderPins();
    notify({ type: "pin-updated", index: pin.data.index, note, annotations: snapshotPins(), viewport: viewportNow() });
  };

  const removePinAt = (index: number) => {
    const pos = index - 1;
    if (pos < 0 || pos >= pins.length) return;
    const [removed] = pins.splice(pos, 1);
    removed?.rectEl.remove();
    removed?.badgeEl.remove();
    if (activePinIndex === index) closePopover();
    else if (activePinIndex !== null && activePinIndex > index) activePinIndex -= 1;
    renderPins();
    notify({ type: "pin-removed", index, annotations: snapshotPins(), viewport: viewportNow() });
  };

  const clearAllPins = () => {
    for (const p of pins) {
      p.rectEl.remove();
      p.badgeEl.remove();
    }
    pins.length = 0;
    closePopover();
    renderPins();
    notify({ type: "pins-cleared", annotations: [], viewport: viewportNow() });
  };

  const isOwnEvent = (e: Event): boolean => {
    if (e.target === host || e.target === vignette) return true;
    const path = typeof e.composedPath === "function" ? e.composedPath() : [];
    return path.includes(host) || path.includes(vignette) || path.includes(shadow);
  };

  const onMouseMove = (e: MouseEvent) => {
    if (isOwnEvent(e)) {
      hoverBox.style.display = "none";
      hoverTag.style.display = "none";
      return;
    }
    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (
      !target ||
      target === host ||
      target === vignette ||
      target === document.documentElement ||
      target === document.body
    ) {
      hoverBox.style.display = "none";
      hoverTag.style.display = "none";
      return;
    }
    const r = target.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) {
      hoverBox.style.display = "none";
      hoverTag.style.display = "none";
      return;
    }
    hoverBox.style.display = "block";
    hoverBox.style.left = `${r.left}px`;
    hoverBox.style.top = `${r.top}px`;
    hoverBox.style.width = `${r.width}px`;
    hoverBox.style.height = `${r.height}px`;

    const id = target.getAttribute("id")?.trim();
    const cls = target.classList[0];
    hoverTag.textContent = `${target.localName}${id ? `#${id}` : cls ? `.${cls}` : ""} · ${Math.round(r.width)}×${Math.round(r.height)}`;
    hoverTag.style.display = "block";
    const top = r.top >= 26 ? r.top - 24 : Math.min((window.innerHeight || 600) - 24, r.bottom + 4);
    hoverTag.style.left = `${Math.max(6, Math.min((window.innerWidth || 800) - 180, r.left))}px`;
    hoverTag.style.top = `${top}px`;
  };

  const blockEvent = (e: Event) => {
    if (isOwnEvent(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  const onClick = (e: MouseEvent) => {
    if (isOwnEvent(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (activePinIndex !== null) savePopover();
    if (pins.length >= maxPins) {
      hudText.textContent = labels.limitReached;
      setTimeout(updateHud, 1800);
      return;
    }
    const target = document.elementFromPoint(e.clientX, e.clientY);
    if (!target || target === host) return;
    const index = pins.length + 1;
    const data = extractPin(target, index);
    const rectEl = document.createElement("div");
    rectEl.className = "pin-rect";
    const badgeEl = document.createElement("button");
    badgeEl.type = "button";
    badgeEl.className = "pin-badge";
    badgeEl.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const idx = pins.findIndex((p) => p.badgeEl === badgeEl) + 1;
      if (idx > 0) openPopover(idx);
    });
    pinsLayer.append(rectEl, badgeEl);
    pins.push({ el: target, data, rectEl, badgeEl });
    renderPins();
    openPopover(index);
    notify({
      type: "pin-added",
      index,
      point: { x: e.clientX, y: e.clientY },
      pin: { ...data },
      annotations: snapshotPins(),
      viewport: viewportNow(),
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (activePinIndex !== null) closePopover();
      else {
        destroy();
        notify({ type: "exited" });
      }
    }
  };

  popInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      savePopover();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closePopover();
    }
  });
  popSave.addEventListener("click", () => savePopover());
  popDel.addEventListener("click", () => {
    if (activePinIndex !== null) removePinAt(activePinIndex);
  });
  doneBtn.addEventListener("click", () => {
    if (activePinIndex !== null) savePopover();
    notify({ type: "request-capture" });
  });
  clearBtn.addEventListener("click", () => clearAllPins());
  exitBtn.addEventListener("click", () => {
    destroy();
    notify({ type: "exited" });
  });

  const onRuntimeMessage = (
    raw: unknown,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ): boolean | undefined => {
    if (!raw || typeof raw !== "object") return undefined;
    const msg = raw as Record<string, unknown>;
    if (msg[MSG_TAG] !== 1) return undefined;
    if (msg.type === "stop") {
      destroy();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "remove-pin" && typeof msg.index === "number") {
      removePinAt(msg.index);
      sendResponse({ ok: true, annotations: snapshotPins() });
      return false;
    }
    if (msg.type === "update-note" && typeof msg.index === "number" && typeof msg.note === "string") {
      const pin = pins[msg.index - 1];
      if (pin) {
        pin.data.note = msg.note.trim().slice(0, 1000);
        if (activePinIndex === msg.index) popInput.value = pin.data.note;
        renderPins();
      }
      sendResponse({ ok: true, annotations: snapshotPins() });
      return false;
    }
    if (msg.type === "clear-pins") {
      clearAllPins();
      sendResponse({ ok: true });
      return false;
    }
    if (msg.type === "prepare-capture") {
      if (activePinIndex !== null) savePopover();
      const current = snapshotPins();
      const vp = viewportNow();
      layer.classList.add("is-hidden");
      vignette.style.display = "none";
      requestAnimationFrame(() => {
        sendResponse({
          ok: true,
          url: location.href,
          title: document.title,
          viewport: vp,
          annotations: current,
        });
      });
      return true;
    }
    if (msg.type === "restore-after-capture") {
      layer.classList.remove("is-hidden");
      vignette.style.display = "";
      renderPins();
      sendResponse({ ok: true });
      return false;
    }
    return undefined;
  };

  document.addEventListener("mousemove", onMouseMove, true);
  document.addEventListener("pointerdown", blockEvent, true);
  document.addEventListener("mousedown", blockEvent, true);
  document.addEventListener("mouseup", blockEvent, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("scroll", scheduleRender, { capture: true, passive: true });
  window.addEventListener("resize", scheduleRender, { passive: true });
  chrome.runtime.onMessage.addListener(onRuntimeMessage);

  function destroy() {
    if (rafId) cancelAnimationFrame(rafId);
    document.removeEventListener("mousemove", onMouseMove, true);
    document.removeEventListener("pointerdown", blockEvent, true);
    document.removeEventListener("mousedown", blockEvent, true);
    document.removeEventListener("mouseup", blockEvent, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("scroll", scheduleRender, true);
    window.removeEventListener("resize", scheduleRender);
    chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    host.remove();
    vignette.remove();
    if (win.__talosAnnotator?.destroy === destroy) delete win.__talosAnnotator;
  }

  win.__talosAnnotator = { destroy };
  updateHud();
  return { ok: true };
}
