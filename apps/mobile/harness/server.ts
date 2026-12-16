/**
 * The screen harness's server (harness/README.md): answers the phone app's requests with the fixtures, so the real
 * screens draw on the web with the mockups' sample data. `bun harness/server.ts [port]`. Nothing here talks to a real
 * server; the session is a fixed one.
 */
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAndroidOfflineFixture } from "./android-offline";
import { AI_FIXTURES } from "./areas/ai";
import { BOARD_FIXTURES } from "./areas/board";
import { CONVERSATION_FIXTURES } from "./areas/conversation";
import { LIVE_FIXTURES } from "./areas/live";
import { MARKETPLACE_FIXTURES } from "./areas/marketplace";
import { PEOPLE_FIXTURES } from "./areas/people";
import { SETTINGS_FIXTURES } from "./areas/settings";
import { TABS_FIXTURES } from "./areas/tabs";
import { TOOLS_FIXTURES } from "./areas/tools";
import { VOICE_AUDIO, VOICE_FIXTURES, WA_PICTURES } from "./areas/voice";
import { readDefaults } from "./defaults";
import { AURORA, FIXTURES as CORE, IMAGES, IPE, imageOfArtifact, ME, SESSION, VENTO } from "./fixtures";

/** Each area's answers (`areas/`) before the core's, so an area may answer a route the core answers too. */
const FIXTURES = [
  ...LIVE_FIXTURES,
  ...AI_FIXTURES,
  ...VOICE_FIXTURES,
  ...TABS_FIXTURES,
  ...BOARD_FIXTURES,
  ...PEOPLE_FIXTURES,
  ...SETTINGS_FIXTURES,
  ...TOOLS_FIXTURES,
  ...MARKETPLACE_FIXTURES,
  ...CONVERSATION_FIXTURES,
  ...CORE,
];

const port = Number(process.argv[2] ?? 8098);
const repoRoot = join(import.meta.dir, "../../..");
const { routes: defaults, fill } = readDefaults(repoRoot);
const quiet = process.env.HARNESS_QUIET === "1";
const androidOffline = process.env.HARNESS_ANDROID_OFFLINE === "1" ? createAndroidOfflineFixture() : null;

const cors = (req: Request): Record<string, string> => ({
  "access-control-allow-origin": req.headers.get("origin") ?? "*",
  "access-control-allow-credentials": "true",
  "access-control-allow-headers": req.headers.get("access-control-request-headers") ?? "*",
  "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
  "access-control-expose-headers": "set-auth-token, set-cookie",
});

const json = (req: Request, body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...cors(req) } });

/**
 * `HARNESS_FAIL=<pattern>`: every API request whose path matches answers 500, to see a screen's error state
 * (`HARNESS_FAIL='/channels/[^/]+/messages$'` fails a conversation's messages; `HARNESS_FAIL='^/api/app/'` every
 * workspace route). Unset: nothing fails.
 */
const failing = process.env.HARNESS_FAIL ? new RegExp(process.env.HARNESS_FAIL) : null;

/**
 * `HARNESS_HANG=<pattern>`: every API request whose path matches never answers, to see a screen's slow state (a
 * server stalled under load: `HARNESS_HANG='/artifacts/[^/]+$'` keeps a file card waiting on its details).
 */
const hanging = process.env.HARNESS_HANG ? new RegExp(process.env.HARNESS_HANG) : null;

/**
 * `HARNESS_PORTAL=elsewhere`: the server's approval portal is another workspace's (ADR 9001 §18), as the server answers
 * every other workspace: `GET /me` says `portal: false` and the portal's routes answer 404 `portal.off`. Portal then
 * says "Em breve", and nothing of the portal shows. Unset: the portal is this workspace's.
 */
const portalElsewhere = process.env.HARNESS_PORTAL === "elsewhere";
const PORTAL_ROUTE = /^\/api\/app\/organizations\/[^/]+\/portal(?:\/|$)/;

/** `HARNESS_SIGNED_OUT=1`: no session, so the app opens on Entrar (its first screen and the e-mail behind it). */
const signedOut = process.env.HARNESS_SIGNED_OUT === "1";
const me = () =>
  portalElsewhere ? { ...ME, organizations: ME.organizations.map((o) => ({ ...o, portal: false })) } : ME;

/**
 * The person's sidebar view (pins and their own categories, `SidebarView`), kept in memory so a category made on a
 * screen is there when the screen reads it back (`GET`/`PUT …/me/sidebar/view`). `HARNESS_FOLDERS=1` starts it with
 * two categories of the sample workspace (the clients' groups, and two of the team's agents). Unset and never saved:
 * the empty view of the defaults.
 */
const SIDEBAR_VIEW = /^\/api\/app\/organizations\/[^/]+\/me\/sidebar\/view$/;
let sidebarView: Record<string, unknown> | null =
  process.env.HARNESS_FOLDERS === "1"
    ? {
        agentSort: "recent",
        showAllAgents: false,
        pins: null,
        hiddenAgents: [],
        folders: [
          { id: "f-clientes", name: "Clientes", items: [`c:${AURORA}`, `c:${VENTO}`, `c:${IPE}`] },
          { id: "f-criacao", name: "Criação", items: ["a:a-sony", "a:a-rosa"] },
        ],
      }
    : null;

const seen = new Set<string>();
const log = (line: string) => {
  if (!quiet && !seen.has(line)) {
    seen.add(line);
    console.log(line);
  }
};

Bun.serve({
  port,
  ...(androidOffline ? { hostname: "127.0.0.1" } : {}),
  async fetch(req, server) {
    const url = new URL(req.url);
    const path = url.pathname;
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
    const androidAnswer = await androidOffline?.answer(req, path);
    if (androidAnswer) return androidAnswer;
    if (path === "/api/ws" || path.startsWith("/api/ws")) {
      if (server.upgrade(req)) return;
      return new Response("no", { status: 400 });
    }
    if (path.startsWith("/img/")) {
      const svg = IMAGES[path.slice(5).replace(/\.svg$/, "")];
      if (!svg) return new Response("no", { status: 404, headers: cors(req) });
      return new Response(svg, { headers: { "content-type": "image/svg+xml", ...cors(req) } });
    }
    // The apps' marks the web serves (`/connectors/instagram.svg`, `/brands/canva.svg`), from the web's own files.
    const mark = path.match(/^\/(connectors|brands)\/([a-z0-9-]+)\.svg$/);
    if (mark) {
      const file = Bun.file(new URL(`../../web/public/${mark[1]}/${mark[2]}.svg`, import.meta.url));
      return new Response(file, { headers: { "content-type": "image/svg+xml", ...cors(req) } });
    }
    // A file's bytes and its picture (`…/artifacts/{id}/file`, `…/picture`): the sample picture behind it.
    const fileOf = path.match(/^\/api\/app\/organizations\/[^/]+\/artifacts\/([^/]+)\/(file|picture)$/);
    if (fileOf) {
      const svg = imageOfArtifact(fileOf[1] ?? "");
      if (!svg) return new Response("no", { status: 404, headers: cors(req) });
      return new Response(svg, { headers: { "content-type": "image/svg+xml", ...cors(req) } });
    }
    if (hanging && path.startsWith("/api/") && hanging.test(path)) {
      log(`HANGING ${req.method} ${path}`);
      return new Promise<Response>(() => {});
    }
    if (failing && path.startsWith("/api/") && failing.test(path)) {
      log(`FAILING ${req.method} ${path}`);
      return json(req, { error: { code: "internal", message: "harness: failing on purpose" } }, 500);
    }
    // A WhatsApp photo, or a video's first frame: the sample picture behind it (`WA_PICTURES`).
    const waFile = path.match(/\/whatsapp\/accounts\/[^/]+\/messages\/([^/]+)\/(file|thumb)$/);
    const waPicture = waFile ? WA_PICTURES[waFile[1] ?? ""] : undefined;
    if (
      req.method === "GET" &&
      waPicture &&
      (waFile?.[2] === "thumb" || waFile?.[1] !== "00000000-0000-4000-8000-000000000935")
    ) {
      return new Response(IMAGES[waPicture] ?? "", { headers: { "content-type": "image/svg+xml", ...cors(req) } });
    }
    // A voice message's audio (WhatsApp's and the app's): a short tone, made once by ffmpeg in the system's temp.
    if (req.method === "GET" && VOICE_AUDIO.some((p) => p.test(path))) {
      const file = join(tmpdir(), "talos-harness-voice.m4a");
      if (!existsSync(file)) {
        Bun.spawnSync([
          "ffmpeg",
          "-hide_banner",
          "-loglevel",
          "error",
          "-y",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=220:duration=40",
          "-af",
          "volume=0.2",
          "-c:a",
          "aac",
          "-b:a",
          "64k",
          file,
        ]);
      }
      return new Response(Bun.file(file), { headers: { "content-type": "audio/mp4", ...cors(req) } });
    }
    if (path === "/api/auth/get-session") return json(req, signedOut ? null : SESSION);
    if (path.startsWith("/api/auth/")) return json(req, {});
    if (path === "/api/app/me") return json(req, me());
    if (portalElsewhere && PORTAL_ROUTE.test(path))
      return json(req, { error: { code: "portal.off", message: "This server has no approval portal" } }, 404);
    if (path === "/api/health") return json(req, { ok: true });
    // A write's JSON body, for the fixtures that answer from it (a new session, a call's number).
    const sent = req.method === "GET" ? null : await req.json().catch(() => null);
    if (SIDEBAR_VIEW.test(path)) {
      if (req.method === "PUT" && sent && typeof sent === "object" && "view" in sent)
        sidebarView = (sent as { view: Record<string, unknown> }).view;
      if (sidebarView) {
        log(`kept    ${req.method} ${path}`);
        return json(req, { view: sidebarView });
      }
    }
    for (const f of FIXTURES) {
      if (f.method !== req.method) continue;
      const m = path.match(f.pattern);
      if (!m) continue;
      const given = typeof f.body === "function" ? f.body(m, url, sent) : f.body;
      // An answer of `undefined` passes the request on to the next fixture that matches.
      if (given === undefined) continue;
      // Completed from the client's own type for this route, so a fixture names only what matters.
      const route = defaults.find((d) => d.method === req.method && d.pattern.test(path));
      const body = route ? fill(route.type, given) : given;
      log(`fixture ${req.method} ${path}`);
      return json(req, body);
    }
    for (const d of defaults) {
      if (d.method !== req.method || !d.pattern.test(path)) continue;
      log(`empty   ${req.method} ${path}  (${d.template})`);
      return json(req, d.body);
    }
    if (req.method !== "GET") {
      log(`write   ${req.method} ${path}`);
      return json(req, {});
    }
    log(`MISSING ${req.method} ${path}${url.search}`);
    return json(req, { error: { code: "harness.missing", message: path } }, 404);
  },
  websocket: {
    open() {
      androidOffline?.websocketOpened();
    },
    // Realtime stays quiet: the screens read what the fixtures answered.
    message() {},
  },
});

console.log(`harness server on http://localhost:${port} (${defaults.length} client routes known)`);
