/**
 * A browser DOM (happy-dom) for unit tests, shared by `packages/ui` and
 * `apps/web`.
 *
 * Backend tests run in the same `bun test` process, and some of their
 * dependencies change behaviour when they see a browser (PGlite looks for
 * `window`). So the DOM is attached only while a DOM test file runs:
 *
 * - the root `bunfig.toml` preloads `testing/preload.ts`, which attaches the
 *   DOM, evaluates the DOM-sensitive libraries once (React DOM, Radix,
 *   Testing Library, TanStack Router read `window`/`document` when they load),
 *   then detaches it again (`testing/preload-done.ts`);
 * - each DOM test file calls `setupDom()`, which attaches it in `beforeAll` and
 *   detaches it in `afterAll`.
 *
 * Bun's own networking, streams, timers, crypto and encoding globals are
 * never replaced.
 */
import { afterAll, beforeAll } from "bun:test";
import { Duplex } from "node:stream";
import { createGunzip, createInflate, createInflateRaw } from "node:zlib";
import { Window } from "happy-dom";

const KEEP_NATIVE = new Set([
  "fetch",
  "Request",
  "Response",
  "Headers",
  "FormData",
  "WebSocket",
  "URL",
  "URLSearchParams",
  "AbortController",
  "AbortSignal",
  "Blob",
  "File",
  "ReadableStream",
  "WritableStream",
  "TransformStream",
  "TextEncoder",
  "TextDecoder",
  "crypto",
  "performance",
  "console",
  "MessageChannel",
  "MessagePort",
  "BroadcastChannel",
  "Worker",
  "WebAssembly",
]);

/** Globals that Bun also defines (or that backend code probes) and that must be happy-dom's during a DOM test. */
const SWAPPED = [
  "window",
  "document",
  "navigator",
  "location",
  "history",
  "localStorage",
  "sessionStorage",
  "Event",
  "EventTarget",
  "CustomEvent",
  "MessageEvent",
  "ErrorEvent",
  "CloseEvent",
] as const;

type Store = Record<string, unknown>;
const g = globalThis as unknown as Store;

interface DomState {
  window: Window;
  native: Map<string, PropertyDescriptor | undefined>;
  attached: boolean;
  /** The DOM's prototypes (and the document) as the window was made: what each file's end puts back (`resetWindow`). */
  made: Map<object, Map<PropertyKey, PropertyDescriptor>>;
  /** The runtime's own stack hooks, kept before any test file loads Babel (`resetWindow`). */
  stack: { prepare: typeof Error.prepareStackTrace; limit: number };
}

/** Own properties and their descriptors, symbols included. */
const ownOf = (target: object) =>
  new Map(
    Reflect.ownKeys(target).map((key) => [key, Object.getOwnPropertyDescriptor(target, key) as PropertyDescriptor]),
  );

/** The objects a test patches for layout or visibility: every DOM class's prototype, and the document itself. */
function patchable(window: Window): object[] {
  const w = window as unknown as Store;
  const protos = Object.getOwnPropertyNames(window)
    .filter((name) => /^(Node|Element|Document|CharacterData|Text|EventTarget|(HTML|SVG)\w*Element)$/.test(name))
    .map((name) => (w[name] as { prototype?: object } | undefined)?.prototype)
    .filter((proto): proto is object => typeof proto === "object" && proto !== null);
  // Documents don't inherit from `window.Document.prototype` (see `traverseLikeABrowser`): theirs, as found.
  return [...new Set([...protos, Object.getPrototypeOf(window.document), window.document])];
}

/** `same` when two descriptors say the same: one a test put back by value, or never touched. */
const same = (a: PropertyDescriptor, b: PropertyDescriptor) =>
  a.value === b.value && a.get === b.get && a.set === b.set && a.writable === b.writable;

/**
 * Puts `target` back as `made` had it: a property a test added goes, one it changed comes back. A test that stood in
 * a getter on `HTMLElement.prototype` (a height, a width) and "restored" it only when it had been an own property
 * there left it on for every later file, since happy-dom keeps those on `Element.prototype`. The document keeps what
 * React writes on it as it runs (a `_react…` or `__react…` mark), or React would listen twice.
 */
function putBack(target: object, made: Map<PropertyKey, PropertyDescriptor>, isDocument: boolean) {
  for (const key of Reflect.ownKeys(target)) {
    const was = made.get(key);
    if (was) continue;
    if (isDocument && (typeof key === "symbol" || key.startsWith("_"))) continue;
    Reflect.deleteProperty(target, key);
  }
  for (const [key, was] of made) {
    const now = Object.getOwnPropertyDescriptor(target, key);
    if (now && same(now, was)) continue;
    try {
      Object.defineProperty(target, key, was);
    } catch {
      // A property the runtime made fixed: left as it is.
    }
  }
}

const INFLATE: Record<string, () => Duplex> = {
  gzip: createGunzip,
  deflate: createInflate,
  "deflate-raw": createInflateRaw,
};

/** The browser's `DecompressionStream` on node:zlib: it streams, and a corrupt input errors it. */
class ZlibDecompressionStream {
  constructor(format: string) {
    const inflate = INFLATE[format];
    if (!inflate) throw new TypeError(`Unsupported compression format: '${format}'`);
    // Its `readable` and `writable` sides: all that `pipeThrough` takes.
    Object.assign(this, Duplex.toWeb(inflate()));
  }
}

/**
 * Two things a browser does and happy-dom doesn't, which DOMPurify (mermaid's sanitizer) relies on. Without them it
 * drops the first element and keeps the rest as is, `<script>` and `onclick` included. Installed before any library
 * loads: DOMPurify takes both when it does.
 *
 * - `Node.prototype`'s `nodeName` getter names every kind of node (DOMPurify reads names through it, so markup can't
 *   clobber them). happy-dom's returns "".
 * - A NodeIterator keeps its place when the node it returned last is removed. happy-dom's stops there.
 */
function traverseLikeABrowser(window: Window) {
  const nodeProto = window.Node.prototype;
  const ownName = Object.getOwnPropertyDescriptor(nodeProto, "nodeName")?.get;
  Object.defineProperty(nodeProto, "nodeName", {
    configurable: true,
    get(this: Node) {
      for (let p = Object.getPrototypeOf(this); p && p !== nodeProto; p = Object.getPrototypeOf(p)) {
        const get = Object.getOwnPropertyDescriptor(p, "nodeName")?.get;
        if (get) return get.call(this);
      }
      return ownName?.call(this) ?? "";
    },
  });
  // Not `window.Document.prototype`: that's a subclass made for this window, and documents don't inherit from it.
  let documentProto: object = window.document;
  while (!Object.hasOwn(documentProto, "createNodeIterator")) documentProto = Object.getPrototypeOf(documentProto);
  Object.defineProperty(documentProto, "createNodeIterator", {
    configurable: true,
    writable: true,
    value(root: Node, whatToShow = 0xffffffff, filter: NodeFilter | null = null) {
      const accepts = (node: Node) =>
        (whatToShow & (1 << (node.nodeType - 1))) !== 0 &&
        (typeof filter === "function" ? filter(node) : (filter?.acceptNode(node) ?? 1)) === 1;
      const following = (node: Node) => {
        // A <template>'s content isn't in the tree (happy-dom lists it as the template's children).
        if (node.firstChild?.parentNode === node) return node.firstChild;
        for (let n: Node | null = node; n && n !== root; n = n.parentNode) if (n.nextSibling) return n.nextSibling;
        return null;
      };
      // The node returned last, and the last one returned that was still in place: where to go on from if it's gone.
      let last: Node | null = null;
      let kept: Node | null = null;
      return {
        root,
        whatToShow,
        filter,
        nextNode() {
          let next = last === null ? root : root.contains(last) ? following(last) : kept && following(kept);
          while (next && !accepts(next)) next = following(next);
          if (!next) return null;
          if (last && root.contains(last)) kept = last;
          last = next;
          return next;
        },
        detach() {},
      };
    },
  });
}

/** The address every DOM test file starts on (`state`'s window). */
const HOME = "http://localhost:3000/";

function state(): DomState {
  const existing = g.__agentesDom as DomState | undefined;
  if (existing) return existing;
  const window = new Window({ url: HOME, width: 1280, height: 900 });
  traverseLikeABrowser(window);
  const w = window as unknown as Store;
  // DOM classes and helpers Bun doesn't have are installed once and stay
  // (harmless for backend code, which never looks for them).
  for (const key of Object.getOwnPropertyNames(window)) {
    if (KEEP_NATIVE.has(key) || key.startsWith("_") || key in globalThis) continue;
    if ((SWAPPED as readonly string[]).includes(key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(window, key);
    if (!descriptor) continue;
    try {
      Object.defineProperty(globalThis, key, { ...descriptor, configurable: true });
    } catch {
      // Ignore properties the runtime refuses.
    }
  }
  // Layout APIs happy-dom lacks and Radix calls.
  const proto = window.HTMLElement.prototype as unknown as Store;
  proto.scrollIntoView ??= () => {};
  proto.hasPointerCapture ??= () => false;
  proto.releasePointerCapture ??= () => {};
  proto.setPointerCapture ??= () => {};
  // A node prints as its tag and a short start of its markup. A failing `expect(node).toBe(other)` prints both sides,
  // and Bun's printer walked a happy-dom node's whole graph (its window, document, listeners) until the process held
  // tens of gigabytes and was killed without a word, the guard's timer never getting a turn.
  (window.Node.prototype as unknown as Record<symbol, unknown>)[Bun.inspect.custom] = function (this: Node) {
    const markup = (this as Partial<Element>).outerHTML ?? this.textContent ?? "";
    return `${this.nodeName} ${markup.length > 300 ? `${markup.slice(0, 300)}…` : markup}`;
  };
  class NoopResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  w.ResizeObserver ??= NoopResizeObserver;
  g.ResizeObserver ??= w.ResizeObserver;
  // Every browser has it; older Bun releases (and happy-dom) don't.
  g.DecompressionStream ??= ZlibDecompressionStream;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  const native = new Map<string, PropertyDescriptor | undefined>();
  for (const key of SWAPPED) native.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  const made = new Map(patchable(window).map((target) => [target, ownOf(target)]));
  const stack = { prepare: Error.prepareStackTrace, limit: Error.stackTraceLimit };
  const created: DomState = { window, native, attached: false, made, stack };
  g.__agentesDom = created;
  return created;
}

/** The happy-dom window used by every DOM test. */
export const domWindow = () => state().window;

/** A window apart from that one, for a script that listens on its window for good: what it leaves there goes with it. */
export const ownWindow = () => new Window({ url: HOME });

export function attachDom() {
  const s = state();
  if (s.attached) return;
  const w = s.window as unknown as Store;
  for (const key of SWAPPED) {
    const value = key === "window" ? s.window : w[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  s.attached = true;
}

export function detachDom() {
  const s = state();
  if (!s.attached) return;
  for (const key of SWAPPED) {
    const descriptor = s.native.get(key);
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete g[key];
  }
  s.attached = false;
}

/**
 * Leaves the one window every DOM test file shares as the next file expects a fresh browser: nothing kept in its
 * storage (a collapsed sidebar, an answered question, a remembered language), back on its own address (a test that
 * followed a link to the billing service left the next file's links on that origin), and no attribute a page set on
 * `<html>` or `<body>` (theme, language, a scroll lock), and the DOM's prototypes as they were made (`putBack`). Each
 * file passed alone and failed after another one before.
 */
function resetWindow({ window, made, stack }: DomState) {
  for (const [target, own] of made) putBack(target, own, target === window.document);
  // Babel's first parse (the React compiler in browser-card-request) replaces `Error.prepareStackTrace` for good, and
  // Bun's then refuses `Error.captureStackTrace` on anything but a real Error: Vite's bundled follow-redirects does
  // that as it loads, so every stylesheet test after it failed between its tests (as dialog-sections.test.ts says).
  Error.prepareStackTrace = stack.prepare;
  Error.stackTraceLimit = stack.limit;
  for (const storage of [window.localStorage, window.sessionStorage]) {
    try {
      storage.clear();
    } catch {
      // A storage a test replaced with one that throws: nothing to clear.
    }
  }
  if (window.location.href !== HOME) window.happyDOM.setURL(HOME);
  for (const element of [window.document.documentElement, window.document.body]) {
    for (const name of element.getAttributeNames()) element.removeAttribute(name);
  }
  window.document.title = "";
}

/** Call at the top level of every DOM test file. */
export function setupDom() {
  beforeAll(attachDom);
  afterAll(async () => {
    // Unmount what the file rendered first: a mounted component's timer (a highlight, a poll) would
    // fire after the DOM is gone and set state with no `window` ("Unhandled error between tests").
    const { cleanup, fireEvent, render } = await import("@testing-library/react");
    cleanup();
    // A press a test left down (a `mouseDown` with no `mouseUp`) stays down in React's own memory, and React then takes
    // no text selection in any later file (the composer's formatting bar never opened): a release through a root lets go.
    const { createElement } = await import("react");
    const { container } = render(createElement("div"));
    fireEvent.mouseUp(container);
    cleanup();
    s().window.document.body.innerHTML = "";
    resetWindow(s());
    // Let React's scheduler finish work queued by the file's last test (it runs on a MessageChannel
    // task and reads `window.event`); detaching first made it throw "window is not defined" between
    // files, now and then. Flush that same queue, not only the timer queue behind it: a channel we
    // post after React's own is answered after it, and the loop catches work a task schedules again.
    for (let i = 0; i < 10; i++) {
      await new Promise<void>((resolve) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          channel.port1.close();
          channel.port2.close();
          resolve();
        };
        channel.port2.postMessage(null);
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    detachDom();
  });
}

const s = state;
