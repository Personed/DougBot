import { isolatedPage, PAGE_SANDBOX } from "./isolated-page";

/**
 * Sandboxed runtime HTML & bridge injected into installed Mini-Apps (docs/adr/doug-0133-mini-apps.md).
 * Adapted from OpenMausBot (`shared/app-frame/bridge.ts` & `document.ts`, Copyright 2026 Milind Soni and OpenMausBot
 * contributors, Apache-2.0) and layered over TALOS's `isolatedPage` (`PAGE_CSP`, `PAGE_SANDBOX`).
 */

export const LOCAL_APP_FRAME_SANDBOX = PAGE_SANDBOX;

export interface LocalAppHostConfig {
  appId: string;
  theme: "light" | "dark";
  locale: string;
  token: string;
  can: {
    state: boolean;
    connectors: boolean;
  };
  fontFace?: string;
}

export type LocalAppFrameMessage =
  | { type: "ready" }
  | { type: "engaged" }
  | {
      type: "rpc";
      id: string;
      method: string;
      params: Record<string, unknown>;
      engaged: boolean;
    };

const THEME_CSS = `:root{--ink:#151514;--muted:#5c5c58;--raised:#fff;--line:rgba(23,23,22,.1);color-scheme:light}
html[data-theme=dark]{--ink:#efefec;--muted:#a3a39e;--raised:#1c1c1b;--line:rgba(255,255,255,.12);color-scheme:dark}`;

const BRIDGE_JS = `(() => {
  const b = window.__talosBoot || {};
  const token = String(b.token || "");
  document.documentElement.dataset.theme = b.theme === "dark" ? "dark" : "light";
  let lastEngaged = 0;
  let seq = 0;
  const pending = new Map();
  const themeListeners = new Set();

  const noteEngaged = () => {
    lastEngaged = Date.now();
    try { parent.postMessage({ talosApp: 1, token, type: "engaged" }, "*"); } catch {}
  };
  window.addEventListener("pointerdown", noteEngaged, true);
  window.addEventListener("keydown", noteEngaged, true);

  window.addEventListener("message", (ev) => {
    const m = ev.data;
    if (!m || typeof m !== "object" || m.talosAppHost !== 1 || m.token !== token) return;
    if (m.type === "theme" && (m.theme === "light" || m.theme === "dark")) {
      document.documentElement.dataset.theme = m.theme;
      for (const fn of themeListeners) {
        try { fn(m.theme); } catch {}
      }
      return;
    }
    if (m.type === "rpc:res" && typeof m.id === "string") {
      const entry = pending.get(m.id);
      if (!entry) return;
      pending.delete(m.id);
      if (m.ok) entry.resolve(m.result);
      else entry.reject(new Error((m.error && m.error.message) || "RPC failed"));
    }
  });

  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = "rpc_" + (++seq);
    const engaged = Date.now() - lastEngaged < 10000;
    pending.set(id, { resolve, reject });
    try {
      parent.postMessage({ talosApp: 1, token, type: "rpc", id, method, params: params || {}, engaged }, "*");
    } catch (e) {
      pending.delete(id);
      reject(e);
    }
  });

  const api = Object.freeze({
    appId: String(b.appId || ""),
    locale: String(b.locale || "en"),
    get theme() { return document.documentElement.dataset.theme === "dark" ? "dark" : "light"; },
    onTheme(fn) {
      if (typeof fn === "function") themeListeners.add(fn);
      return () => themeListeners.delete(fn);
    },
    ready() {
      try { parent.postMessage({ talosApp: 1, token, type: "ready" }, "*"); } catch {}
    },
    state: Object.freeze({
      get: (key) => rpc("talos/state/get", { key }).then((r) => (r ? r.value : null)),
      set: (key, value) => rpc("talos/state/set", { key, value }),
      keys: () => rpc("talos/state/keys", {}).then((r) => (r && Array.isArray(r.keys) ? r.keys : [])),
    }),
    connectors: Object.freeze({
      list: () => rpc("talos/connectors/list", {}).then((r) => (r && Array.isArray(r.connectors) ? r.connectors : [])),
      call: (connector, tool, args) => rpc("talos/connectors/call", { connector, tool, args: args || {} }),
    }),
  });

  Object.defineProperty(window, "talos", { value: api, enumerable: true, configurable: false });
  if (!window.agentes) {
    const listeners = new Set();
    let localState = {};
    Object.defineProperty(window, "agentes", {
      value: Object.freeze({
        set(name, value) { localState = { ...localState, [name]: value }; for (const fn of listeners) try { fn(localState); } catch {} },
        on(fn) { if (typeof fn === "function") { listeners.add(fn); fn(localState); } return () => listeners.delete(fn); },
        draw(name, opts) { if (Array.isArray(opts) && opts.length) this.set(name, opts[0]); },
      }),
      enumerable: true,
      configurable: false,
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => api.ready(), { once: true });
  } else {
    queueMicrotask(() => api.ready());
  }
})();`;

/** Builds the complete sandboxed HTML document for an installed Mini-App iframe. */
export function localAppPage(html: string, host: LocalAppHostConfig): string {
  const { fontFace, ...boot } = host;
  const json = JSON.stringify(boot).replace(/</g, "\\u003c");
  const head = `<meta name="viewport" content="width=device-width,initial-scale=1"><style>${fontFace ?? ""}${THEME_CSS}</style><script>window.__talosBoot=${json};</script><script>${BRIDGE_JS}</script>`;
  return isolatedPage(html, head);
}

/** Validates and parses a `postMessage` payload from a Mini-App sandboxed iframe matching `token`. */
export function parseLocalAppMessage(raw: unknown, token: string): LocalAppFrameMessage | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  if (m.talosApp !== 1 || m.token !== token) return null;
  if (m.type === "ready") return { type: "ready" };
  if (m.type === "engaged") return { type: "engaged" };
  if (m.type === "rpc") {
    if (typeof m.id !== "string" || !m.id || m.id.length > 64) return null;
    if (typeof m.method !== "string" || !m.method || m.method.length > 120) return null;
    const params =
      m.params && typeof m.params === "object" && !Array.isArray(m.params) ? (m.params as Record<string, unknown>) : {};
    return {
      type: "rpc",
      id: m.id,
      method: m.method,
      params,
      engaged: m.engaged === true,
    };
  }
  return null;
}
