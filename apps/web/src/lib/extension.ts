import type { SocketFactory, SocketLike } from "@talos/client";
import { type PageAnnotation, type PageRef, type PageViewport, pageRefOf } from "@talos/client/lib/page-ref";
import { useSyncExternalStore } from "react";
import { setPendingAnnotatedPage } from "./annotations";
import { extensionOrigin, inExtension } from "./extension-env";

/**
 * The site inside the TALOS browser extension's side panel (docs/adr/doug-0078-browser-extension.md). The panel
 * loads the site with `?surface=extension` in a frame; the site remembers it for the frame's life and talks to the
 * panel with `postMessage`, only with its parent and only when that parent is an extension page. The site never reads
 * a tab itself: it asks, and the panel reads the tab in the person's browser and answers with the page.
 *
 * Site → panel: `ready`, `read-page` (the tab beside, to send with the next message), `open` (a link, opened in a
 * tab beside the panel). Panel → site: `tab` (the tab beside: title and address, or null), `page` (what it read),
 * `page-error` (it couldn't: no permission yet, which the panel asks for itself, or a page it may not read).
 */

const TAG = "doug-extension";

export { inExtension };

export interface BesideTab {
  title: string;
  url: string;
}

export interface ExtensionPage {
  /** The tab beside the panel, when the panel knows it (an http or https page). */
  tab: BesideTab | null;
  /** `reading` while the panel reads it; `ready` with `page` once it came, until sent or dropped. */
  status: "idle" | "reading" | "ready";
  page: PageRef | null;
  /** The panel couldn't read the page the last time it was asked. */
  failed: boolean;
}

export interface ExtensionAnnotating {
  active: boolean;
  capturing: boolean;
  annotations: PageAnnotation[];
  viewport?: PageViewport;
  failed: boolean;
}

let state: ExtensionPage = { tab: null, status: "idle", page: null, failed: false };
let annotateState: ExtensionAnnotating = { active: false, capturing: false, annotations: [], failed: false };
const listeners = new Set<() => void>();
const annotateListeners = new Set<() => void>();
const set = (next: Partial<ExtensionPage>) => {
  state = { ...state, ...next };
  for (const l of listeners) l();
};
const setAnnotate = (next: Partial<ExtensionAnnotating>) => {
  annotateState = { ...annotateState, ...next };
  for (const l of annotateListeners) l();
};

function post(message: Record<string, unknown>): boolean {
  const origin = inExtension() ? extensionOrigin() : null;
  if (!origin) return false;
  window.parent.postMessage({ [TAG]: 1, ...message }, origin);
  return true;
}

const text = (value: unknown, max: number) => (typeof value === "string" ? value.slice(0, max) : undefined);

function pageFrom(value: unknown): PageRef | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const url = text(v.url, 2048);
  if (!url || !/^https?:\/\//i.test(url)) return null;
  const selection = text(v.selection, 4000);
  const body = text(v.text, 30_000);
  return {
    url,
    title: text(v.title, 300) || url,
    ...(selection ? { selection } : {}),
    ...(body ? { text: body } : {}),
  };
}

let started = false;

/** Listens to the panel and tells it the site is ready; nothing outside the extension. Called once at boot. */
export function startExtensionBridge() {
  if (started || !inExtension()) return;
  started = true;
  const origin = extensionOrigin();
  document.documentElement.dataset.surface = "extension";
  window.addEventListener("message", (event) => {
    if (event.origin !== origin || event.source !== window.parent) return;
    const data = event.data as Record<string, unknown> | null;
    if (data?.[TAG] !== 1) return;
    if (data.type === "tab") {
      const tab = data.tab as Record<string, unknown> | null;
      const url = tab ? text(tab.url, 2048) : undefined;
      set({ tab: url && /^https?:\/\//i.test(url) ? { url, title: text(tab?.title, 300) || url } : null });
    } else if (data.type === "page") {
      const page = pageFrom(data.page);
      set(page ? { status: "ready", page, failed: false } : { status: "idle", page: null, failed: true });
    } else if (data.type === "page-error") {
      set({ status: state.page ? "ready" : "idle", failed: true });
    } else if (data.type === "tab-link") {
      const linkId = typeof data.linkId === "string" && /^[\w-]{8,64}$/.test(data.linkId) ? data.linkId : null;
      setTabLink(
        linkId ? { linkId, allowed: data.allowed === true, mode: data.mode === "auto" ? "auto" : "approve" } : null,
      );
    } else if (data.type === "tab-reply" && typeof data.id === "string") {
      void answerTabCall(data.id, data.reply);
    } else if (data.type === "annotate-state") {
      const active = data.active === true;
      const parsed =
        active && Array.isArray(data.annotations)
          ? (pageRefOf({
              page: {
                url: state.tab?.url ?? "https://example.invalid",
                title: state.tab?.title,
                annotations: data.annotations,
              },
            })?.annotations ?? [])
          : [];
      setAnnotate({
        active,
        capturing: false,
        annotations: active ? parsed : [],
        failed: !active && typeof data.reason === "string",
      });
    } else if (data.type === "annotate-update") {
      const parsed = pageRefOf({
        page: {
          url: state.tab?.url ?? "https://example.invalid",
          title: state.tab?.title,
          viewport: data.viewport,
          annotations: data.annotations,
        },
      });
      setAnnotate({
        active: true,
        annotations: parsed?.annotations ?? [],
        viewport: parsed?.viewport ?? annotateState.viewport,
        failed: false,
      });
    } else if (data.type === "annotate-captured") {
      const page = pageRefOf({ page: data.page });
      setAnnotate({ active: false, capturing: false, annotations: [], viewport: undefined, failed: !page });
      if (page) {
        let screenshot: File | null = null;
        const mimeType =
          typeof data.mimeType === "string" && /^image\/(jpeg|png|webp)$/.test(data.mimeType)
            ? data.mimeType
            : "image/jpeg";
        if (data.screenshot instanceof ArrayBuffer && data.screenshot.byteLength > 0) {
          screenshot = new File([data.screenshot], "anotacao-pagina.jpg", { type: mimeType });
        } else if (ArrayBuffer.isView(data.screenshot) && data.screenshot.byteLength > 0) {
          const view = data.screenshot;
          const bytes = new Uint8Array(view.byteLength);
          bytes.set(new Uint8Array(view.buffer, view.byteOffset, view.byteLength));
          screenshot = new File([bytes], "anotacao-pagina.jpg", { type: mimeType });
        }
        set({ status: "idle", page: null, failed: false });
        setPendingAnnotatedPage(page, screenshot);
      }
    }
  });
  post({ type: "ready" });
}

/** Asks the panel for the tab beside it; the page comes back as `page` (or `failed`). */
export function readBesidePage() {
  if (post({ type: "read-page" })) set({ status: "reading", failed: false });
}

/** The page attached to the next message: gone once sent, or by its ×. */
export function dropBesidePage() {
  set({ status: "idle", page: null, failed: false });
}

/** Starts visual annotation mode on the active tab beside the side panel (docs/adr/doug-0087-browser-annotation-mode.md). */
export function startBesideAnnotate() {
  if (post({ type: "annotate-start" })) setAnnotate({ failed: false });
}

/** Exits visual annotation mode without attaching. */
export function stopBesideAnnotate() {
  if (post({ type: "annotate-stop" })) setAnnotate({ active: false, capturing: false, annotations: [], failed: false });
}

/** Removes a single pin (`1..10`) while annotating in the beside tab. */
export function removeBesidePin(index: number) {
  post({ type: "annotate-remove", index });
}

/** Updates a pin's user note while annotating in the beside tab. */
export function updateBesidePinNote(index: number, note: string) {
  setAnnotate({
    annotations: annotateState.annotations.map((pin) => (pin.index === index ? { ...pin, note } : pin)),
  });
  post({ type: "annotate-note", index, note });
}

/** Captures the annotated screenshot + DOM/framework pins and attaches them to the composer. */
export function captureBesideAnnotate() {
  if (post({ type: "annotate-capture" })) setAnnotate({ capturing: true, failed: false });
}

const subscribeAnnotate = (listener: () => void) => {
  annotateListeners.add(listener);
  return () => annotateListeners.delete(listener);
};
const snapshotAnnotate = () => annotateState;

export function useExtensionAnnotate(): ExtensionAnnotating {
  return useSyncExternalStore(subscribeAnnotate, snapshotAnnotate, snapshotAnnotate);
}

/**
 * A link opened in a tab beside the panel, which then reads it for the conversation (where the person let it read
 * that site). False outside the extension: the link opens as it always did.
 */
export function openBeside(url: string): boolean {
  if (!/^https?:\/\//i.test(url)) return false;
  return post({ type: "open", url });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const snapshot = () => state;

export function useExtensionPage(): ExtensionPage {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** A link's plain click in the side panel: opened beside (`openBeside`); a modified click left to the browser. */
export function besideClick(
  e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; preventDefault(): void },
  href: string,
) {
  if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  if (openBeside(href)) e.preventDefault();
}

/**
 * The realtime socket in the side panel: Chrome sends no cookie with a WebSocket handshake from the panel's frame, so
 * each (re)connection first asks for a one-use ticket with an ordinary request, which carries the cookie
 * (`POST /api/app/realtime/ticket`), and opens `/api/ws` with it. Any other socket is opened as it is.
 */
export function ticketedSocket(open: SocketFactory): SocketFactory {
  return (url) => {
    const at = new URL(url);
    const orgId = at.searchParams.get("orgId");
    if (at.pathname !== "/api/ws" || !orgId) return open(url);
    let inner: SocketLike | null = null;
    let closed = false;
    const proxy: SocketLike = {
      get readyState() {
        return inner ? inner.readyState : closed ? 3 : 0;
      },
      get binaryType() {
        return inner?.binaryType;
      },
      send: (data) => inner?.send(data),
      close: (code, reason) => {
        closed = true;
        inner?.close(code, reason);
      },
      onopen: null,
      onmessage: null,
      onclose: null,
      onerror: null,
    };
    const fail = () => {
      if (closed) return;
      closed = true;
      proxy.onclose?.({ code: 1006 });
    };
    fetch("/api/app/realtime/ticket", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ orgId }),
    })
      .then((res) => (res.ok ? (res.json() as Promise<{ ticket: string }>) : null))
      .then((out) => {
        if (closed || !out?.ticket) return fail();
        at.searchParams.set("ticket", out.ticket);
        const socket = open(at.toString());
        inner = socket;
        socket.onopen = (ev) => proxy.onopen?.(ev);
        socket.onmessage = (ev) => proxy.onmessage?.(ev);
        socket.onerror = (ev) => proxy.onerror?.(ev);
        socket.onclose = (ev) => {
          closed = true;
          proxy.onclose?.(ev);
        };
      })
      .catch(fail);
    return proxy;
  };
}

// ── The person's own browser for agents (docs/adr/doug-0079-person-browser.md) ────────────────────────────────────

/**
 * The panel's link: its id for this opening and whether the person lets agents act in this window now. The app beats
 * it to the server while it is open (`useTabLinkBridge`), takes agents' calls from the realtime socket (`tab.call`),
 * hands them to the panel and posts the panel's answers: it never acts in a tab itself.
 */
export interface TabLinkState {
  linkId: string;
  allowed: boolean;
  /** "Aprovar envios" (`approve`, the default) or "Automático" (`auto`): chosen in the panel. */
  mode: "approve" | "auto";
}

let tabLink: TabLinkState | null = null;
let tabOrg: string | null = null;
const tabListeners = new Set<() => void>();

function setTabLink(next: TabLinkState | null) {
  tabLink = next;
  for (const l of tabListeners) l();
}

async function answerTabCall(id: string, reply: unknown) {
  if (!tabOrg || !/^[0-9a-f-]{36}$/i.test(id)) return;
  await fetch(`/api/app/organizations/${tabOrg}/tab-calls/${id}`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reply }),
  }).catch(() => undefined);
}

const TAB_BEAT_MS = 30_000;

/**
 * In the side panel only: keeps the panel's link alive in this workspace and relays agents' calls to the panel.
 * `onUserEvent`: the realtime connection's user events.
 */
export function startTabLinkBridge(
  orgId: string,
  onUserEvent: (listener: (event: { type: string }) => void) => () => void,
): () => void {
  if (!inExtension()) return () => undefined;
  tabOrg = orgId;
  const base = `/api/app/organizations/${orgId}/tab-link`;
  const send = (method: "PUT" | "DELETE", payload: Record<string, unknown>) =>
    fetch(base, {
      method,
      credentials: "same-origin",
      keepalive: method === "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).catch(() => undefined);
  let sent: string | null = null;
  const beat = () => {
    if (tabLink) void send("PUT", { ...tabLink });
    else if (sent) void send("DELETE", { linkId: sent });
    sent = tabLink?.linkId ?? null;
  };
  const onChange = () => beat();
  tabListeners.add(onChange);
  beat();
  const timer = window.setInterval(() => tabLink && beat(), TAB_BEAT_MS);
  const leave = () => {
    if (tabLink) void send("DELETE", { linkId: tabLink.linkId });
  };
  window.addEventListener("pagehide", leave);
  const off = onUserEvent((raw) => {
    const event = raw as { type: string; id?: unknown; linkId?: unknown; call?: unknown };
    if (event.type !== "tab.call" || typeof event.id !== "string" || !tabLink) return;
    if (event.linkId !== tabLink.linkId) return;
    const id = event.id;
    const hand = (call: unknown) => post({ type: "tab-call", id, call });
    if (event.call && typeof event.call === "object") hand(event.call);
    else
      void fetch(`/api/app/organizations/${orgId}/tab-calls/${id}`, { credentials: "same-origin" })
        .then((r) => (r.ok ? (r.json() as Promise<{ call: unknown }>) : null))
        .then((out) => out && hand(out.call))
        .catch(() => undefined);
  });
  // Asks the panel for its link now: it may have said it before this workspace was open.
  post({ type: "tab-link?" });
  return () => {
    off();
    tabListeners.delete(onChange);
    window.clearInterval(timer);
    window.removeEventListener("pagehide", leave);
    leave();
    if (tabOrg === orgId) tabOrg = null;
  };
}
