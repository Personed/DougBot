/**
 * The app's own pages (`index.html` for the popover, Welcome, Preferences and the notch; `cover.html` for the main
 * window's cover) are served from the packed app by a scheme of their own, `talos-desktop://app/…`, never from
 * `file://`. The scheme is privileged before the app is ready (`privilegedScheme`, start.ts) and answered by the
 * default session (`installProtocol`):
 *
 *  - only the host `app`, only GET and HEAD;
 *  - the path is resolved under `out/renderer` and must stay inside it (`..`, encoded or not, and absolute paths
 *    are refused with `relative()`);
 *  - every answer is `no-store`, `nosniff`, with the type its extension says and the page's strict CSP.
 *
 * The CSP is the app's own pages' (what `tauri.conf.json` held, `ipc:` aside): it is set here, on these answers only.
 * The main window loads the server's own page, which sets its own headers; nothing here (nor `hardenSession`) ever
 * touches them.
 */
import { readFile } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { api } from "./api";
import { appRoot } from "./paths";

export const SCHEME = "talos-desktop";
export const HOST = "app";

/** The CSP of the app's own pages. */
export const LOCAL_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:*; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'";

/** The same for the development server (`electron-vite dev`), which needs its own scripts and socket. */
export const DEV_CSP = LOCAL_CSP.replace(
  "script-src 'self'",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
).replace("connect-src 'self'", "connect-src 'self' ws://127.0.0.1:* ws://localhost:*");

export const MIME: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
};

/** The scheme's privileges, told to Electron before the app is ready. */
export const privilegedScheme = {
  scheme: SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true },
} as const;

/** Where the built pages are: `out/renderer` of the app (in its archive when packed). */
export const rendererRoot = (): string => join(appRoot(), "out", "renderer");

/** The development server's address (`electron-vite dev` sets it), or null. */
export const devUrl = (): string | null => {
  const url = process.env.ELECTRON_RENDERER_URL;
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
      ? parsed.origin
      : null;
  } catch {
    return null;
  }
};

/** The address of one of the app's own pages, on the packed pages or (in development) the Vite server. */
export function appPage(page: "index.html" | "cover.html" = "index.html"): string {
  const dev = devUrl();
  return dev ? `${dev}/${page}` : `${SCHEME}://${HOST}/${page}`;
}

/** Whether `url` is one of the app's own pages (what its windows may stay on). */
export function isAppPage(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol === `${SCHEME}:`) return parsed.host === HOST;
  const dev = devUrl();
  return dev !== null && parsed.origin === dev;
}

/**
 * The file a request names, inside `root`, or null: the wrong host, a path that leaves the folder, a name with a NUL
 * or a backslash (Windows reads that as a separator), or nothing there to name (`/` is `index.html`).
 */
export function assetPath(root: string, url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== `${SCHEME}:` || parsed.host !== HOST) return null;
  let path: string;
  try {
    path = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }
  if (path.includes("\0") || path.includes("\\")) return null;
  if (path === "/" || path === "") path = "/index.html";
  const base = resolve(root);
  const file = resolve(base, `.${path}`);
  const inside = relative(base, file);
  if (inside === "" || inside.startsWith("..") || isAbsolute(inside) || inside.split(sep).includes("..")) return null;
  return file;
}

/** The headers every answer carries. */
export function headersFor(file: string, csp: string = LOCAL_CSP): Record<string, string> {
  const normalized = file.replace(/\\/g, "/");
  return {
    "Content-Type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
    "Cache-Control": normalized.includes("/assets/") ? "public, max-age=31536000, immutable" : "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": csp,
  };
}

/** `<html>` carrying the person's own theme from its first byte, so the page never paints in another one. */
export function withTheme(html: string, theme: "light" | "dark" | null): string {
  if (!theme) return html;
  return html.replace(/<html(?![^>]*\sdata-theme=)/, `<html data-theme="${theme}"`);
}

export interface ProtocolOptions {
  root?: string;
  /** The person's own light or dark, for the cover's page (cover.ts `savedTheme`). */
  theme?: () => "light" | "dark" | null;
  read?: (file: string) => Promise<Buffer>;
}

/** One request answered: the file, or 403/404/405. */
export async function answer(
  request: { url: string; method?: string },
  options: ProtocolOptions = {},
): Promise<Response> {
  const method = (request.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD")
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  const file = assetPath(options.root ?? rendererRoot(), request.url);
  if (!file) return new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } });
  let bytes: Buffer;
  try {
    bytes = await (options.read ?? readFile)(file);
  } catch {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const headers = headersFor(file);
  let body: Buffer | string = bytes;
  if (extname(file).toLowerCase() === ".html") {
    body = withTheme(bytes.toString("utf8"), options.theme?.() ?? null);
  }
  return new Response(method === "HEAD" ? null : (body as BodyInit), { status: 200, headers });
}

/** Serves the scheme from the default session. After the app is ready. */
export function installProtocol(options: ProtocolOptions = {}): void {
  const { session } = api();
  session.defaultSession.protocol.handle(SCHEME, (request) => answer(request, options));
}

/**
 * What a session does for the app's own pages and for nothing else: the development server's pages get the dev CSP in
 * their headers (the packed pages get theirs from `answer`); a remote page's headers are never touched. Permissions:
 * the page of a server (or of the app) may use the microphone and camera (voice messages, calls), the clipboard (the
 * spreadsheet's, the canvas's and the code boxes' Colar read it), full screen, notifications and the pointer lock, and
 * record the screen (Report a bug: the system's own picker where it has one, else the whole main screen); nothing else is
 * granted to any page. The default session's, and the same on every session a server window loads in (sessions.ts).
 */
export function hardenSession(
  isServerPage: (url: string) => boolean,
  target: import("electron").Session = api().session.defaultSession,
): void {
  const dev = devUrl();
  if (dev) {
    target.webRequest.onHeadersReceived({ urls: [`${dev}/*`] }, (details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, "Content-Security-Policy": [DEV_CSP] } });
    });
  }
  const granted = new Set([
    "media",
    "clipboard-read",
    "clipboard-sanitized-write",
    "display-capture",
    "fullscreen",
    "notifications",
    "pointerLock",
    "mediaKeySystem",
  ]);
  const allowed = (permission: string, url: string): boolean =>
    granted.has(permission) && (isAppPage(url) || isServerPage(url));
  target.setPermissionRequestHandler((contents, permission, callback) => {
    callback(allowed(permission, contents.getURL()));
  });
  target.setPermissionCheckHandler((_contents, permission, origin) => allowed(permission, origin));
  target.setDisplayMediaRequestHandler(
    (request, callback) => {
      if (!request.videoRequested || !allowed("display-capture", request.securityOrigin ?? request.frame?.url ?? "")) {
        callback({});
        return;
      }
      void api()
        .desktopCapturer.getSources({ types: ["screen"] })
        .then(
          (sources) => {
            const screen = sources[0];
            if (!screen) return callback({});
            callback(displayMediaAnswer(screen, request.audioRequested, process.platform));
          },
          () => callback({}),
        );
    },
    { useSystemPicker: true },
  );
}

/**
 * What a screen recording gets when the system has no picker of its own: the first screen, and its sound only on
 * Windows (Electron's loopback, which macOS refuses).
 */
export function displayMediaAnswer<S>(
  screen: S,
  audioRequested: boolean,
  platform: NodeJS.Platform,
): { video: S; audio?: "loopback" } {
  return audioRequested && platform === "win32" ? { video: screen, audio: "loopback" } : { video: screen };
}
