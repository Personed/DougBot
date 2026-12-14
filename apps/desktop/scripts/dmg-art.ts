/**
 * Draws the background of the macOS .dmg's window (electron-builder.yml `dmg`): the name, the team's bots in an arc
 * over the brand's bright green, dots that grow towards the edges, a hill, and a glass card under the app and under
 * Applications with an arrow between them. Run by CI before packaging on macOS (`bun apps/desktop/scripts/dmg-art.ts`).
 *
 * The window is 720×500 points with its title bar, which takes about 32 of them: nothing that matters is below 468.
 * The picture is 500 tall all the same, so a thinner title bar shows no bare strip. The app is at (200, 312) and
 * Applications at (520, 312). Finder draws the icons and their names over the picture, the names in black even on a
 * dark Mac: they always sit on a light card. No text but the name, so it suits any language.
 *
 * The bots are art/dmg/<bot>.png: the avatar kit's glass, 260 px, turned to their left. The kit draws them with WebGL,
 * which CI's Mac has no browser for, so the pictures are committed.
 *
 * Outputs (ignored by git): build/dmg/background.png (720×500) and background@2x.png (1440×1000), joined on
 * macOS into build/dmg/background.tiff (both sizes in one file, for Retina and non-Retina screens).
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { name, picture } from "./brand-art";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The window and the icons' centers, in points (electron-builder.yml `dmg`). */
const W = 720;
const H = 500;
const APP = [200, 312] as const;
const APPS = [520, 312] as const;

const INK = "#0B0B0B";
/** The team along the arc, from the app's side to Applications'. */
const TEAM = ["rosa", "sony", "kiara", "chess", "junin", "mark"];

const DEFS = `<defs>
  <radialGradient id="green" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="1" gradientTransform="translate(360 0) scale(648 468)"><stop offset="0" stop-color="#EAFFB5"/><stop offset=".48" stop-color="#fbbf4c"/><stop offset="1" stop-color="#f0a705"/></radialGradient>
  <linearGradient id="hill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#F0FFC9" stop-opacity=".8"/><stop offset="1" stop-color="#F0FFC9" stop-opacity="0"/></linearGradient>
  <linearGradient id="card" x1="0" y1="0" x2=".9" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".85"/><stop offset=".55" stop-color="#fff" stop-opacity=".45"/><stop offset="1" stop-color="#fff" stop-opacity=".61"/></linearGradient>
  <linearGradient id="foot" x1="0" y1="0" x2="0" y2="1"><stop offset=".78" stop-color="#e09d00" stop-opacity="0"/><stop offset="1" stop-color="#e09d00" stop-opacity=".4"/></linearGradient>
  <linearGradient id="rim" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity=".6"/></linearGradient>
  <filter id="soft" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="16"/></filter>
  <filter id="drop" x="-30%" y="-30%" width="160%" height="170%"><feDropShadow dx="0" dy="10" stdDeviation="8" flood-color="#5a4900" flood-opacity=".46"/></filter>
  <filter id="grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".75" numOctaves="3" seed="4"/><feColorMatrix type="saturate" values="0"/><feComponentTransfer><feFuncA type="linear" slope="0" intercept="1"/></feComponentTransfer></filter>
  <mask id="sky"><rect width="${W}" height="${H}" fill="#fff"/><ellipse cx="360" cy="480" rx="440" ry="130" fill="#000"/></mask>
</defs>`;

/** The hill the cards stand on, a soft shade behind its edge. */
function hill(): string {
  return `<g mask="url(#sky)"><ellipse cx="360" cy="466" rx="440" ry="130" fill="#8a6b00" fill-opacity=".3" filter="url(#soft)"/></g>
  <ellipse cx="360" cy="480" rx="440" ry="130" fill="url(#hill)"/>
  <path d="M-80 480A440 130 0 0 1 800 480" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="2"/>`;
}

/** Dots on a staggered grid: none behind the team and the cards, bigger towards the edges. */
function dots(): string {
  let out = "";
  for (let y = 6, row = 0; y < H; y += 12, row++)
    for (let x = row % 2 ? 12 : 6; x < W + 6; x += 12) {
      const r = Math.min(3.6, (Math.hypot((x - 360) / 400, (y - 190) / 270) - 0.5) * 5.4);
      if (r > 0.3) out += `<circle cx="${x}" cy="${y}" r="${r.toFixed(2)}"/>`;
    }
  return `<g fill="#9a8000" fill-opacity=".34">${out}</g>`;
}

/** A bot of the team, `i`th along the arc, leaning with it. */
function bot(id: string, i: number): string {
  const size = 94;
  const t = i / (TEAM.length - 1);
  const x = 118 + 484 * t;
  const y = 176 - Math.sin(Math.PI * t) * 42;
  const data = readFileSync(join(root, "art", "dmg", `${id}.png`)).toString("base64");
  return `<g transform="translate(${x} ${y}) rotate(${-12 + 24 * t})" filter="url(#drop)"><image x="${-size / 2}" y="${-size / 2}" width="${size}" height="${size}" href="data:image/png;base64,${data}"/></g>`;
}

/** The glass card under an icon and its name. */
function card([cx, cy]: readonly [number, number]): string {
  const box = `x="${cx - 76}" y="${cy - 72}" width="152" height="168" rx="34"`;
  return `<rect x="${cx - 62}" y="${cy - 36}" width="124" height="140" rx="30" fill="#5a4900" fill-opacity=".45" filter="url(#soft)"/>
  <rect ${box} fill="#fbc96b"/><rect ${box} fill="url(#card)"/><rect ${box} fill="url(#foot)"/>
  <rect x="${cx - 75.25}" y="${cy - 71.25}" width="150.5" height="166.5" rx="33.25" fill="none" stroke="url(#rim)" stroke-width="1.5"/>`;
}

/** Three chevrons from the app to Applications, each darker. */
function arrow(): string {
  const x = (APP[0] + APPS[0]) / 2 - 29.25;
  return [0.25, 0.53, 1]
    .map(
      (alpha, i) =>
        `<path d="M${x + i * 24} ${APP[1] - 10.5}l10.5 10.5l-10.5 10.5" fill="none" stroke="${INK}" stroke-opacity="${alpha}" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
    .join("");
}

function background(k: number) {
  const body = [
    DEFS,
    `<rect width="${W}" height="${H}" fill="url(#green)"/>`,
    hill(),
    dots(),
    `<g style="mix-blend-mode:overlay" opacity=".42"><rect width="${W}" height="${H}" filter="url(#grain)"/></g>`,
    name(W / 2, 36, 160, INK),
    ...TEAM.map(bot),
    card(APP),
    card(APPS),
    arrow(),
  ].join("");
  return picture(W, H, "#fbbf4c", body, k);
}

const dir = join(root, "build", "dmg");
mkdirSync(dir, { recursive: true });
const one = join(dir, "background.png");
const two = join(dir, "background@2x.png");
writeFileSync(one, background(1).png());
writeFileSync(two, background(2).png());
if (process.platform === "darwin") {
  // One TIFF with both sizes: Finder picks the one the screen needs.
  const tiff = spawnSync("tiffutil", ["-cathidpicheck", one, two, "-out", join(dir, "background.tiff")], {
    stdio: "inherit",
  });
  if (tiff.status !== 0) throw new Error("tiffutil could not join the .dmg backgrounds");
  console.log("dmg art: background.png, background@2x.png and background.tiff written");
} else {
  console.log("dmg art: background.png and background@2x.png written (the .tiff is joined on macOS)");
}
