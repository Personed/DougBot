import type { BrowserInspectElement, MachineReplies } from "@talos/adapters/machine-protocol";

/**
 * Pure read-only DOM + framework inspection expression executed via direct CDP `Runtime.evaluate` on the agent
 * browser's `PageLink` (outside the `agent-browser` daemon lock; docs/adr/doug-0087-browser-annotation-mode.md).
 *
 * Mirrors the Chrome extension's `annotate-script.ts` + `framework-probe.ts` contract and redaction rules:
 * never reads `.value` of password or sensitive inputs, redacts `<input>`/`<textarea>` `value` attributes in
 * `outerHtmlSnippet`, and probes React Fiber, Vue, Svelte, Web Component, and `data-testid` read-only.
 */
export function inspectElementExpression(x: number, y: number): string {
  const px = Number.isFinite(x) ? Math.max(0, Math.min(100_000, x)) : 0;
  const py = Number.isFinite(y) ? Math.max(0, Math.min(100_000, y)) : 0;
  return `((x, y) => {
    try {
      const vp = {
        width: Math.max(1, Math.round(window.innerWidth || document.documentElement.clientWidth || 1)),
        height: Math.max(1, Math.round(window.innerHeight || document.documentElement.clientHeight || 1)),
        dpr: Math.round((window.devicePixelRatio || 1) * 100) / 100,
      };
      const base = { url: location.href, title: document.title, viewport: vp };
      let el = document.elementFromPoint(x, y);
      let guard = 0;
      while (el && guard++ < 10) {
        const sr = el.shadowRoot;
        if (!sr) break;
        const inner = sr.elementFromPoint(x, y);
        if (!inner || inner === el) break;
        el = inner;
      }
      if (!el) return { found: false, ...base };

      const isSensitive = (node) => {
        const t = node.localName;
        if (t !== "input" && t !== "textarea") return false;
        const type = (node.getAttribute("type") || "").toLowerCase();
        if (type === "password" || type === "hidden") return true;
        const ac = (node.getAttribute("autocomplete") || "").toLowerCase();
        if (ac.includes("password") || ac.includes("cc-") || ac.includes("one-time-code")) return true;
        const nm = ((node.getAttribute("name") || "") + " " + (node.getAttribute("id") || "")).toLowerCase();
        return /\\b(pass(word|wd)?|secret|token|api[_-]?key|cvv|cvc|card|credit|ssn|cpf|pin)\\b/.test(nm);
      };

      const esc = (v) => (typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(v) : v.replace(/[^a-zA-Z0-9_-]/g, "\\\\$&"));

      const buildSelector = (node) => {
        const id = (node.getAttribute("id") || "").trim();
        if (id) {
          const s = "#" + esc(id);
          try { if (document.querySelectorAll(s).length === 1) return s.slice(0, 500); } catch {}
        }
        const tid = (node.getAttribute("data-testid") || "").trim();
        if (tid) {
          const s = '[data-testid="' + tid.replace(/"/g, '\\\\"') + '"]';
          try { if (document.querySelectorAll(s).length === 1) return s.slice(0, 500); } catch {}
        }
        const parts = [];
        let cur = node;
        let depth = 0;
        while (cur && cur.nodeType === 1 && depth++ < 8) {
          const tag = cur.localName;
          if (tag === "html" || tag === "body") { parts.unshift(tag); break; }
          const cid = (cur.getAttribute("id") || "").trim();
          if (cid) { parts.unshift("#" + esc(cid)); break; }
          let seg = tag;
          const cls = Array.from(cur.classList).filter((c) => c && !c.startsWith("__") && c.length <= 40).slice(0, 2);
          if (cls.length) seg += cls.map((c) => "." + esc(c)).join("");
          const p = cur.parentElement;
          if (p) {
            const same = Array.from(p.children).filter((ch) => ch.localName === tag);
            if (same.length > 1) seg += ":nth-of-type(" + (same.indexOf(cur) + 1) + ")";
          }
          parts.unshift(seg);
          const joined = parts.join(" > ");
          try { if (document.querySelectorAll(joined).length === 1) return joined.slice(0, 500); } catch {}
          cur = p;
        }
        return parts.join(" > ").slice(0, 500) || node.localName;
      };

      const ancestors = [];
      let cur = el.parentElement;
      for (let d = 0; cur && d < 10; d++, cur = cur.parentElement) {
        if (cur.localName === "html") break;
        const cid = (cur.getAttribute("id") || "").trim();
        const cls = Array.from(cur.classList).filter((c) => c && c.length <= 32).slice(0, 2);
        let lbl = cur.localName;
        if (cid) lbl += "#" + cid.slice(0, 40);
        else if (cls.length) lbl += "." + cls.join(".");
        ancestors.unshift(lbl.slice(0, 160));
        if (cur.localName === "body") break;
      }

      const accessibleName = (() => {
        const aria = (el.getAttribute("aria-label") || "").trim();
        if (aria) return aria.slice(0, 300);
        const lb = (el.getAttribute("aria-labelledby") || "").trim();
        if (lb) {
          const t = lb.split(/\\s+/).map((id) => document.getElementById(id)?.textContent?.trim() || "").filter(Boolean).join(" ").trim();
          if (t) return t.slice(0, 300);
        }
        const id = (el.getAttribute("id") || "").trim();
        if (id) {
          const label = document.querySelector('label[for="' + esc(id) + '"]');
          if (label && label.textContent && label.textContent.trim()) return label.textContent.trim().slice(0, 300);
        }
        const alt = (el.getAttribute("alt") || el.getAttribute("title") || el.getAttribute("placeholder") || "").trim();
        return alt ? alt.slice(0, 300) : undefined;
      })();

      let dataTestId;
      let dn = el;
      for (let i = 0; i < 6 && dn; i++, dn = dn.parentElement) {
        const tid = (dn.getAttribute("data-testid") || dn.getAttribute("data-test-id") || dn.getAttribute("data-cy") || "").trim();
        if (tid) { dataTestId = tid.slice(0, 200); break; }
      }

      const outerHtmlSnippet = (() => {
        try {
          const clone = el.cloneNode(false);
          for (const attr of Array.from(clone.attributes)) {
            const nm = attr.name.toLowerCase();
            if (nm.startsWith("on")) clone.removeAttribute(attr.name);
            if (nm === "value" && (clone.localName === "input" || clone.localName === "textarea")) {
              clone.setAttribute("value", "[redacted]");
            }
          }
          if (!isSensitive(el) && el.localName !== "input" && el.localName !== "textarea") {
            const inner = (el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 180);
            if (inner) clone.textContent = inner;
          }
          return clone.outerHTML.slice(0, 1200);
        } catch { return undefined; }
      })();

      const r = el.getBoundingClientRect();
      const rect = {
        x: Math.round(r.left * 10) / 10,
        y: Math.round(r.top * 10) / 10,
        width: Math.max(0, Math.round(r.width * 10) / 10),
        height: Math.max(0, Math.round(r.height * 10) / 10),
      };

      const styles = (() => {
        try {
          const cs = getComputedStyle(el);
          const keys = ["color", "backgroundColor", "fontSize", "fontFamily", "display", "position", "padding", "margin", "borderRadius"];
          const out = {};
          let any = false;
          for (const k of keys) {
            const v = (cs[k] || "").trim();
            if (v && v !== "none" && v !== "0px" && v !== "rgba(0, 0, 0, 0)" && v !== "normal") {
              out[k] = v.slice(0, 160);
              any = true;
            }
          }
          return any ? out : undefined;
        } catch { return undefined; }
      })();

      const framework = (() => {
        const parseStack = (stack) => {
          if (typeof stack !== "string") return undefined;
          for (const raw of stack.split("\\n")) {
            const ln = raw.trim();
            if (!ln || ln.includes("react-dom") || ln.includes("node_modules")) continue;
            const m = /\\(?((?:https?:\\/\\/|file:\\/\\/|\\/|webpack:\\/\\/\\/|@fs\\/)[^):\\s]+):(\\d+):(\\d+)\\)?/.exec(ln);
            if (m && m[1]) return { file: m[1].slice(0, 400), line: Number(m[2]), col: Number(m[3]) };
          }
          return undefined;
        };
        let fn = el;
        for (let d = 0; d < 6 && fn; d++, fn = fn.parentElement) {
          for (const k of Object.keys(fn)) {
            if (k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")) {
              let f = fn[k];
              const names = [];
              let source;
              let steps = 0;
              while (f && typeof f === "object" && steps++ < 40) {
                if (!source) {
                  if (f._debugSource && typeof f._debugSource.fileName === "string") {
                    source = {
                      file: f._debugSource.fileName.slice(0, 400),
                      ...(typeof f._debugSource.lineNumber === "number" ? { line: f._debugSource.lineNumber } : {}),
                      ...(typeof f._debugSource.columnNumber === "number" ? { col: f._debugSource.columnNumber } : {}),
                    };
                  } else if (f._debugStack) {
                    const st = typeof f._debugStack === "string" ? f._debugStack : f._debugStack.stack;
                    source = parseStack(st);
                  }
                }
                const tp = f.type;
                let nm = null;
                if (typeof tp === "function") nm = tp.displayName || tp.name || null;
                else if (tp && typeof tp === "object") nm = tp.displayName || (tp.render && (tp.render.displayName || tp.render.name)) || (tp.type && (tp.type.displayName || tp.type.name)) || null;
                if (typeof nm === "string" && nm && !nm.startsWith("_") && names[names.length - 1] !== nm && names.length < 10) {
                  names.push(nm.slice(0, 160));
                }
                f = f.return;
              }
              return {
                kind: "react",
                ...(names[0] ? { component: names[0] } : {}),
                ...(names.length > 1 ? { ancestors: names.slice(1) } : {}),
                ...(source ? { source } : {}),
              };
            }
          }
          if (fn.__vueParentComponent && typeof fn.__vueParentComponent === "object") {
            let comp = fn.__vueParentComponent;
            const names = [];
            let source;
            for (let s = 0; comp && s < 20; s++, comp = comp.parent) {
              const t = comp.type || {};
              const nm = t.name || t.__name;
              if (typeof nm === "string" && nm && names[names.length - 1] !== nm && names.length < 10) names.push(nm.slice(0, 160));
              if (!source && typeof t.__file === "string" && t.__file) source = { file: t.__file.slice(0, 400) };
            }
            return {
              kind: "vue",
              ...(names[0] ? { component: names[0] } : {}),
              ...(names.length > 1 ? { ancestors: names.slice(1) } : {}),
              ...(source ? { source } : {}),
            };
          }
          if (fn.__svelte_meta && fn.__svelte_meta.loc && typeof fn.__svelte_meta.loc.file === "string") {
            const loc = fn.__svelte_meta.loc;
            const comp = loc.file.split(/[\\\\/]/).pop()?.replace(/\\.svelte$/i, "");
            return {
              kind: "svelte",
              ...(comp ? { component: comp.slice(0, 160) } : {}),
              source: { file: loc.file.slice(0, 400), ...(typeof loc.line === "number" ? { line: loc.line } : {}), ...(typeof loc.char === "number" ? { col: loc.char } : {}) },
            };
          }
          if (fn.localName.includes("-")) return { kind: "web-component", component: fn.localName.slice(0, 160) };
        }
        return undefined;
      })();

      const tag = el.localName.toLowerCase().slice(0, 64);
      const id = (el.getAttribute("id") || "").trim().slice(0, 200) || undefined;
      const classes = Array.from(el.classList).filter(Boolean).slice(0, 20).map((c) => c.slice(0, 120));
      const role = (el.getAttribute("role") || "").trim().slice(0, 64) || undefined;
      let text;
      if (!isSensitive(el) && tag !== "input" && tag !== "textarea") {
        const raw = (el.innerText ?? el.textContent ?? "").replace(/\\s+/g, " ").trim();
        if (raw) text = raw.slice(0, 500);
      }

      return {
        found: true,
        ...base,
        element: {
          tag,
          ...(id ? { id } : {}),
          ...(classes.length ? { classes } : {}),
          ...(role ? { role } : {}),
          ...(accessibleName ? { accessibleName } : {}),
          ...(dataTestId ? { dataTestId } : {}),
          selector: buildSelector(el),
          ...(ancestors.length ? { ancestorChain: ancestors } : {}),
          ...(text ? { text } : {}),
          ...(outerHtmlSnippet ? { outerHtmlSnippet } : {}),
          rect,
          ...(styles ? { styles } : {}),
          ...(framework ? { framework } : {}),
        },
      };
    } catch {
      return { found: false };
    }
  })(${px}, ${py})`;
}

const FRAMEWORKS = new Set(["react", "vue", "svelte", "angular", "solid", "web-component", "unknown"]);

const cut = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** Validates and normalizes the raw CDP `Runtime.evaluate` return value into a typed `browser.inspect` reply. */
export function parseInspectReply(raw: unknown): MachineReplies["browser.inspect"] {
  if (!raw || typeof raw !== "object") return { found: false };
  const r = raw as Record<string, unknown>;
  const url = cut(r.url, 2048);
  const title = cut(r.title, 300);
  let viewport: { width: number; height: number; dpr?: number } | undefined;
  if (r.viewport && typeof r.viewport === "object") {
    const vp = r.viewport as Record<string, unknown>;
    if (
      typeof vp.width === "number" &&
      Number.isFinite(vp.width) &&
      vp.width > 0 &&
      typeof vp.height === "number" &&
      Number.isFinite(vp.height) &&
      vp.height > 0
    ) {
      viewport = {
        width: Math.round(vp.width),
        height: Math.round(vp.height),
        ...(typeof vp.dpr === "number" && Number.isFinite(vp.dpr) && vp.dpr > 0 ? { dpr: vp.dpr } : {}),
      };
    }
  }
  const base = { ...(url ? { url } : {}), ...(title ? { title } : {}), ...(viewport ? { viewport } : {}) };
  if (r.found !== true || !r.element || typeof r.element !== "object") return { found: false, ...base };
  const e = r.element as Record<string, unknown>;
  const selector = cut(e.selector, 500);
  const rectRaw = e.rect && typeof e.rect === "object" ? (e.rect as Record<string, unknown>) : null;
  if (
    !selector ||
    !rectRaw ||
    typeof rectRaw.x !== "number" ||
    typeof rectRaw.y !== "number" ||
    typeof rectRaw.width !== "number" ||
    typeof rectRaw.height !== "number"
  ) {
    return { found: false, ...base };
  }
  const list = (v: unknown, maxItems: number, maxLen: number) =>
    Array.isArray(v)
      ? v
          .map((x) => cut(x, maxLen))
          .filter((x): x is string => Boolean(x))
          .slice(0, maxItems)
      : undefined;
  const classes = list(e.classes, 20, 120);
  const ancestorChain = list(e.ancestorChain, 12, 160);

  let styles: Record<string, string> | undefined;
  if (e.styles && typeof e.styles === "object") {
    const next: Record<string, string> = {};
    for (const [k, v] of Object.entries(e.styles as Record<string, unknown>)) {
      const s = cut(v, 160);
      if (s) next[k] = s;
    }
    if (Object.keys(next).length > 0) styles = next;
  }

  let framework: BrowserInspectElement["framework"];
  if (e.framework && typeof e.framework === "object") {
    const f = e.framework as Record<string, unknown>;
    const kind =
      typeof f.kind === "string" && FRAMEWORKS.has(f.kind)
        ? (f.kind as NonNullable<BrowserInspectElement["framework"]>["kind"])
        : undefined;
    const component = cut(f.component, 160);
    const ancestors = list(f.ancestors, 10, 160);
    let source: NonNullable<BrowserInspectElement["framework"]>["source"];
    if (f.source && typeof f.source === "object") {
      const s = f.source as Record<string, unknown>;
      const file = cut(s.file, 400);
      if (file) {
        source = {
          file,
          ...(typeof s.line === "number" && Number.isFinite(s.line) ? { line: Math.floor(s.line) } : {}),
          ...(typeof s.col === "number" && Number.isFinite(s.col) ? { col: Math.floor(s.col) } : {}),
        };
      }
    }
    if (kind || component || ancestors?.length || source) {
      framework = {
        ...(kind ? { kind } : {}),
        ...(component ? { component } : {}),
        ...(ancestors?.length ? { ancestors } : {}),
        ...(source ? { source } : {}),
      };
    }
  }

  const element: BrowserInspectElement = {
    tag: (cut(e.tag, 64) ?? "element").toLowerCase(),
    ...(cut(e.id, 200) ? { id: cut(e.id, 200) } : {}),
    ...(classes?.length ? { classes } : {}),
    ...(cut(e.role, 64) ? { role: cut(e.role, 64) } : {}),
    ...(cut(e.accessibleName, 300) ? { accessibleName: cut(e.accessibleName, 300) } : {}),
    ...(cut(e.dataTestId, 200) ? { dataTestId: cut(e.dataTestId, 200) } : {}),
    selector,
    ...(ancestorChain?.length ? { ancestorChain } : {}),
    ...(cut(e.text, 500) ? { text: cut(e.text, 500) } : {}),
    ...(cut(e.outerHtmlSnippet, 1200) ? { outerHtmlSnippet: cut(e.outerHtmlSnippet, 1200) } : {}),
    rect: {
      x: Math.round(rectRaw.x * 10) / 10,
      y: Math.round(rectRaw.y * 10) / 10,
      width: Math.max(0, Math.round(rectRaw.width * 10) / 10),
      height: Math.max(0, Math.round(rectRaw.height * 10) / 10),
    },
    ...(styles ? { styles } : {}),
    ...(framework ? { framework } : {}),
  };
  return { found: true, ...base, element };
}
