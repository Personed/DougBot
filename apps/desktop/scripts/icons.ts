/**
 * Draws the desktop app's icons. TALOS: the tray glyphs are the official logo, the peek icon (the tile with the Doug's
 * head leaning in from its bottom right corner, docs/adr/doug-0055-redesign-vidro.md) in one color: the tile's outline
 * and the head solid in it, its eyes as holes (the head and eyes are the identity's drawer's,
 * apps/mobile/src/brand/talos-avatar.js); the app icon
 * is the official logo too, the peek icon in color (apps/mobile/src/brand/doug-icons.js). Run by CI
 * before packaging (`bun apps/desktop/scripts/icons.ts`); electron-builder makes the .icns and .ico from the 1024 px
 * master: app-icon.png on macOS, app-icon-tile.png on Windows and Linux (both the peek icon).
 *
 * Outputs (all ignored by git):
 *   resources/icons/tray/{idle,working,paused,offline,update,browsing,needs}.png  36×36 template images (18 pt @2x)
 *   resources/icons/tray/color.png                                 64×64 the peek icon in color (Windows, Linux tray)
 *   build/icons/app-icon.png                                       1024×1024 app icon master, macOS's shape (ADR 0179)
 *   build/icons/app-icon-tile.png                                  1024×1024 the same, a full rounded square (Windows, Linux)
 *   resources/icons/app/<id>.png, <id>-tile.png                    the icons a person may pick, Dock and window
 *
 * Dependencies: a tiny PNG encoder over node:zlib for the tray; resvg for the app icon.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { Resvg } from "@resvg/resvg-js";
import { png, rounded } from "../../mobile/scripts/icon-png.mjs";
import { ICON_LOOKS, iconSvg, READY_ICONS, SHIPPED_ICON, SIDE } from "../../mobile/src/brand/doug-icons.js";
import DougAvatar from "../../mobile/src/brand/talos-avatar.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/* ---------- PNG ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

/** RGBA pixels (width × height × 4) to a PNG file. */
export function encodePng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = new Uint8Array(height * (width * 4 + 1));
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  }
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", new Uint8Array(deflateSync(raw, { level: 9 }))),
    chunk("IEND", new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/* ---------- Tray: 36×36 template images (only alpha counts; macOS tints them) ---------- */

type TrayState = "idle" | "working" | "paused" | "offline" | "update" | "browsing" | "needs";
const TRAY_PX = 36;
/** The tile's square inside the 36 px canvas (a menu bar glyph's 18 pt, with room for the corner badges). */
const TB = { x: 2, y: 2, s: 32 };
const SS = 4; // supersampling per axis
/** Where the head is in the peek icon (doug-icons.js `PEEK`): bigger than the tile, low and right, leaning left. */
const PEEK = { scale: 1.3, x: 0.64, y: 0.68, degrees: -18 };
/**
 * The tray's: the same head, larger, raised a little, toward the middle and leaning less, so at 16 px both eyes are
 * three clear pixels inside the tile (at 1.3 they were two-pixel specks).
 */
const PEEK_TRAY = { scale: 1.5, x: 0.6, y: 0.62, degrees: -14 };
/**
 * Working, the eyes look aside (to the right): the head one 16 px pixel further left (36 / 16 canvas pixels, a share
 * of the tile's side), so the right eye stays inside the tile's edge.
 */
const PEEK_TRAY_ASIDE = { ...PEEK_TRAY, x: PEEK_TRAY.x - 36 / 16 / TB.s };
/** The tile's corners, a share of its side (the icon's rounded square at menu bar size). */
const TILE_R = 0.25;

/** What the eyes do in each state: the drawer's `olhar` (paused: asleep, working: looking aside). */
const LOOK: Record<TrayState, string> = {
  idle: ICON_LOOKS.normal,
  working: ICON_LOOKS.aside,
  paused: ICON_LOOKS.asleep,
  offline: ICON_LOOKS.normal,
  update: ICON_LOOKS.normal,
  browsing: ICON_LOOKS.normal,
  needs: ICON_LOOKS.normal,
};

/** The head in one flat color with its eyes cut out (the drawer's `chapado`), placed as the peek icon's. */
function peekHead(look: string, color: string, id: string, at: typeof PEEK = PEEK): string {
  const inner = DougAvatar.avatar({
    bot: "doug",
    tamanho: 120,
    perto: false,
    brilho: false,
    peca: false,
    material: "chapado",
    cor: color,
    olhar: look,
    id,
  })
    .replace(/^<svg[^>]*>/, "")
    .replace(/<\/svg>$/, "")
    .replace(/<title>[^<]*<\/title>/, "");
  const k = (SIDE * at.scale) / 120;
  return `<g transform="translate(${SIDE * at.x} ${SIDE * at.y}) rotate(${at.degrees}) scale(${k}) translate(-60 -60)">${inner}</g>`;
}

/** The tile's outline in the template glyph, in the 36 px canvas's pixels (1.1 pt at 18 pt): it holds at 16 px. */
const TRAY_RING = 2.4;

/**
 * The glyph's alpha, 0..1 per pixel, read as the color icon reads: the tile's outline, the head solid inside it and
 * its eyes as holes (the head's own, `chapado`), so the Doug is the shape and not the gap around it; the head raised
 * a little (`PEEK_TRAY`) so the eyes stay clear marks at 16 px. Offline: the same, faint.
 */
function trayAlpha(state: TrayState): Float32Array {
  const k = TB.s / SIDE;
  const ring = TRAY_RING / k;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${TRAY_PX * SS}" height="${TRAY_PX * SS}" viewBox="0 0 ${TRAY_PX} ${TRAY_PX}"><defs><clipPath id="t"><rect width="${SIDE}" height="${SIDE}" rx="${SIDE * TILE_R}"/></clipPath></defs><g transform="translate(${TB.x} ${TB.y}) scale(${k})"><g clip-path="url(#t)"><rect x="${ring / 2}" y="${ring / 2}" width="${SIDE - ring}" height="${SIDE - ring}" rx="${SIDE * TILE_R - ring / 2}" fill="none" stroke="#000" stroke-width="${ring}"/>${peekHead(LOOK[state], "#000", "p", state === "working" ? PEEK_TRAY_ASIDE : PEEK_TRAY)}</g></g></svg>`;
  const big = new Resvg(svg, { font: { loadSystemFonts: false } }).render();
  const px = big.pixels;
  const W = TRAY_PX * SS;
  const out = new Float32Array(TRAY_PX * TRAY_PX);
  for (let y = 0; y < TRAY_PX; y++)
    for (let x = 0; x < TRAY_PX; x++) {
      let sum = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) sum += px[((y * SS + sy) * W + x * SS + sx) * 4 + 3] as number;
      out[y * TRAY_PX + x] = sum / (SS * SS * 255);
    }
  if (state === "offline") for (let i = 0; i < out.length; i++) out[i] = (out[i] as number) * 0.45;
  return out;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * A badge in the top-right corner (the tile's solid part, clear of the eyes), cut out of the glyph with a gap around it: a ring while an agent is in its
 * browser, a filled dot when one needs a person, a down arrow when a new version waits. `null`: no badge here.
 */
function badgeCoverage(state: TrayState, px: number, py: number): boolean | null {
  if (state === "browsing" || state === "needs") {
    const d = Math.hypot(px - 28, py - 8);
    if (d > 8) return null;
    if (d > 6.4) return false;
    return state === "needs" ? true : d >= 3.6;
  }
  if (state === "update") {
    const [bx, by] = [27, 9];
    const d = Math.hypot(px - bx, py - by);
    if (d > 8.6) return null;
    if (d > 7.2) return false;
    const half = 1.15;
    return (
      distToSegment(px, py, bx, by - 4, bx, by + 3.2) <= half ||
      distToSegment(px, py, bx - 3, by + 0.4, bx, by + 3.4) <= half ||
      distToSegment(px, py, bx + 3, by + 0.4, bx, by + 3.4) <= half
    );
  }
  return null;
}

function trayPng(state: TrayState): Uint8Array {
  const alpha = trayAlpha(state);
  const rgba = new Uint8Array(TRAY_PX * TRAY_PX * 4);
  for (let y = 0; y < TRAY_PX; y++)
    for (let x = 0; x < TRAY_PX; x++) {
      let badge = 0;
      let inBadge = 0;
      for (let sy = 0; sy < SS; sy++)
        for (let sx = 0; sx < SS; sx++) {
          const hit = badgeCoverage(state, x + (sx + 0.5) / SS, y + (sy + 0.5) / SS);
          if (hit === null) continue;
          inBadge++;
          if (hit) badge++;
        }
      const share = inBadge / (SS * SS);
      const a = (alpha[y * TRAY_PX + x] as number) * (1 - share) + badge / (SS * SS);
      rgba[(y * TRAY_PX + x) * 4 + 3] = Math.round(Math.min(1, a) * 255);
    }
  return encodePng(TRAY_PX, TRAY_PX, rgba);
}

/** Windows' and Linux's tray: the peek icon itself, in color, on its rounded tile (they show icons as drawn). */
function trayColorPng(): Uint8Array {
  return png(rounded(iconSvg({ ...SHIPPED_ICON, pose: "peek" })), 64);
}

/** The official logo: the shipped icon, which peeks. */
const OFFICIAL_ICON = SHIPPED_ICON;

/* ---------- App icon (ADR 0179): the Doug's app icons (apps/mobile/src/brand/doug-icons.js) ---------- */

/**
 * An icon in macOS's shape: its square on Apple's grid (824 of 1024, corners of 185) with the shadow under it, the
 * margin all round transparent.
 */
function macSvg(icon: (typeof READY_ICONS)[keyof typeof READY_ICONS]["light"]): string {
  const inner = iconSvg(icon)
    .replace(/^<svg[^>]*>/, "")
    .replace(/<\/svg>$/, "");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><defs><filter id="mcs" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="14"/></filter><clipPath id="mcc"><rect x="100" y="100" width="824" height="824" rx="185"/></clipPath></defs><rect x="100" y="112" width="824" height="824" rx="185" fill="#000" opacity=".3" filter="url(#mcs)"/><g clip-path="url(#mcc)"><g transform="translate(100 100) scale(${824 / 1024})">${inner}</g></g></svg>`;
}

/**
 * The bundle's masters (1024; electron-builder makes the .icns, .ico and PNGs from one) are the Doug's own drawing, on
 * every system. Every icon's Dock picture (512, macOS's shape) and window picture (256, the rounded square) are what
 * the person may pick while the app runs (electron/main/app-icon.ts shows them from the app's resources): the shipped one is the Doug's drawing too, the
 * others the Doug's app icons, the same as the phone's and the web's.
 */
function appIcons(): {
  master: Uint8Array;
  tile: Uint8Array;
  dock: Map<string, Uint8Array>;
  window: Map<string, Uint8Array>;
} {
  const dock = new Map<string, Uint8Array>();
  const window = new Map<string, Uint8Array>();
  const ids = Object.keys(READY_ICONS) as (keyof typeof READY_ICONS)[];
  for (const id of ids) {
    const { light } = READY_ICONS[id];
    dock.set(id, png(macSvg(light), 512));
    window.set(id, png(rounded(iconSvg(light)), 256));
  }
  const [shipped] = ids;
  if (!shipped) throw new Error("icons: no app icons");
  // TALOS: the shipped icon, on every system, is the official logo, the peek icon (the Doug's head leaning in from
  // the tile's bottom right corner), never the centered front head.
  dock.set(shipped, png(macSvg(OFFICIAL_ICON), 512));
  window.set(shipped, png(rounded(iconSvg(OFFICIAL_ICON)), 256));
  return { master: png(macSvg(OFFICIAL_ICON), 1024), tile: png(rounded(iconSvg(OFFICIAL_ICON)), 1024), dock, window };
}

/* ---------- Write ---------- */

const trayDir = join(root, "resources", "icons", "tray");
mkdirSync(trayDir, { recursive: true });
for (const state of ["idle", "working", "paused", "offline", "update", "browsing", "needs"] as const) {
  writeFileSync(join(trayDir, `${state}.png`), trayPng(state));
}
writeFileSync(join(trayDir, "color.png"), trayColorPng());
const icons = appIcons();
const buildDir = join(root, "build", "icons");
mkdirSync(buildDir, { recursive: true });
writeFileSync(join(buildDir, "app-icon.png"), icons.master);
writeFileSync(join(buildDir, "app-icon-tile.png"), icons.tile);
const appDir = join(root, "resources", "icons", "app");
mkdirSync(appDir, { recursive: true });
for (const [id, bytes] of icons.dock) writeFileSync(join(appDir, `${id}.png`), bytes);
for (const [id, bytes] of icons.window) writeFileSync(join(appDir, `${id}-tile.png`), bytes);
console.log(
  `icons: tray (7 states and the color one), app-icon.png, app-icon-tile.png and ${icons.dock.size} app icons written`,
);
