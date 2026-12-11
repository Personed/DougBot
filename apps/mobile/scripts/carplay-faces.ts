/**
 * The Doug on the car's voice screen (docs/adr/doug-0130-carplay-voice.md): one picture per state, a few frames each,
 * drawn from the identity's own drawing (src/brand/talos-avatar.js) and committed under plugins/carplay/doug, which
 * the CarPlay plugin copies into the app. Apple's voice control image is 150 points at most, its animation a cycle of
 * 0.3 to 5 seconds (`CPVoiceControlState`). It shows the state, never anything of an answer.
 * Run it again after the drawing changes: `bun apps/mobile/scripts/carplay-faces.ts`.
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import TALOS from "../src/brand/talos-avatar.js";
import { CAR_FACES } from "../src/features/carplay/faces";
import { png } from "./icon-png.mjs";

const OUT = join(import.meta.dir, "../plugins/carplay/doug");
/** Points, and the scales the car's screens use. */
const SIZE = 150;
// Twice the points: what car screens are; a sharper one for the few at three times isn't worth the app's weight.
const SCALES = [2];

const avatar = (look: { estado?: string; olhar?: string }, id: string) =>
  (TALOS as { avatar(o: object): string }).avatar({ bot: "doug", id, ...look });

/** One frame: the Doug grown by `scale`, moved by `dx`, over a green glow of `glow` (0 to 1). */
function frame(look: { estado?: string; olhar?: string }, f: { scale: number; dx: number; glow: number }, id: string) {
  const inner = avatar(look, id)
    .replace(/^<svg[^>]*>/, "")
    .replace(/<\/svg>$/, "")
    .replace(/<title>.*?<\/title>/, "");
  const s = f.scale * 0.78;
  const at = 60 - 60 * s;
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">',
    `<defs><filter id="${id}glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="9"/></filter></defs>`,
    f.glow > 0
      ? `<rect x="26" y="26" width="68" height="68" rx="22" fill="#D97706" opacity="${f.glow.toFixed(2)}" filter="url(#${id}glow)"/>`
      : "",
    `<g transform="translate(${(at + f.dx).toFixed(2)} ${at.toFixed(2)}) scale(${s.toFixed(4)})">${inner}</g>`,
    "</svg>",
  ].join("");
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
for (const [state, face] of Object.entries(CAR_FACES))
  face.frames.forEach((f, i) => {
    const svg = frame(f.look ?? face.look, f, `c${state}${i}`);
    for (const scale of SCALES)
      writeFileSync(join(OUT, `doug-car-${state}-${i}@${scale}x.png`), png(svg, SIZE * scale));
  });
console.log(readdirSync(OUT).length, "files in", OUT);
