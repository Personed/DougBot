/**
 * The brand's pictures for the desktop app's installers (installer-art.ts on Windows, dmg-art.ts on macOS): the Doug
 * drawn from the identity's code and the name in curves, rendered with resvg into a pixel `Picture`.
 */
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { svgDoBot, type TALOSEstado } from "../../mobile/src/brand/bots";
import { Picture } from "./pixel-art";

/** Pixels per point: everything is drawn at twice the size it shows at 100%. */
export const K = 2;
/** The brand's dark stage, and the installer's own white header. */
export const STAGE = "#0A0A0A";
export const PAPER = "#FFFFFF";

/** The name in Space Grotesk, drawn as text so the rebrand never keeps an old word in curves. */
const SPACE_GROTESK = join(
  import.meta.dir,
  "..",
  "..",
  "mobile",
  "node_modules",
  "@expo-google-fonts",
  "space-grotesk",
  "700Bold",
  "SpaceGrotesk_700Bold.ttf",
);
const FONT_FILES = [SPACE_GROTESK];

/** The Doug's drawing (a 120 box) at (x, y), `size` wide, in the picture's points. */
export function doug(
  x: number,
  y: number,
  size: number,
  opts: { estado?: TALOSEstado; perto?: boolean; brilho?: boolean },
) {
  const inner = svgDoBot({ bot: "doug", tamanho: 120, perto: false, brilho: false, id: "d", ...opts })
    .replace(/^<svg[^>]*>/, "")
    .replace(/<\/svg>$/, "");
  return `<g transform="translate(${x} ${y}) scale(${size / 120})">${inner}</g>`;
}

/** The name, `width` wide, centered on `cx` with its top at `y`. */
export function name(cx: number, y: number, width: number, fill: string) {
  const size = width / 3.4;
  return `<text x="${cx}" y="${y + size}" text-anchor="middle" font-family="Space Grotesk" font-size="${size}" font-weight="700" letter-spacing="${size * 0.12}" fill="${fill}">TALOS</text>`;
}

/** An SVG of `w`×`h` points on `bg`, as a picture at `k` pixels a point. */
export function picture(w: number, h: number, bg: string, body: string, k = K): Picture {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${bg}"/>${body}</svg>`;
  const img = new Resvg(svg, {
    fitTo: { mode: "width", value: w * k },
    font: { loadSystemFonts: false, fontFiles: FONT_FILES },
  }).render();
  const p = new Picture(img.width, img.height, k);
  const rgba = img.pixels;
  for (let i = 0; i < img.width * img.height; i++)
    for (let c = 0; c < 3; c++) p.px[i * 3 + c] = rgba[i * 4 + c] as number;
  return p;
}
