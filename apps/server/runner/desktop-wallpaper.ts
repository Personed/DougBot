import { type AgentScope, DESKTOP_SIZE, type MachineAgent } from "@talos/adapters/machine-protocol";
import { normalizeAppearance } from "@talos/tokens/look";
import { kitFaceSpec, kitSvg } from "@talos/ui/brand/bot-kit";
import { botDoAgente, corDoBot } from "@talos/ui/brand/talos-time";
import WALLPAPER_BASE64 from "./assets/desktop-wallpaper.png.b64" with { type: "text" };
import { pageLocale, WALLPAPER_WORDS } from "./page-words";
import { xmlEscape } from "./xml";

/**
 * The agent's own wallpaper (docs/adr/doug-0163-agent-wallpaper.md): its bot, as the apps draw it from its look (form,
 * color, eyes, accessory; else from its trade and name: `botDoAgente`), large behind the identity's glass counter,
 * lighting the stage in its own color, its name over it. An SVG drawn once by xfdesktop through gdk-pixbuf's SVG
 * loader (librsvg) in the desktop's own fonts (Noto Sans; Chinese, Japanese and Korean from `fonts-noto-cjk`), its
 * words in its responsible person's language.
 */

/** What draws an agent's bot besides its name and handle, and the language its words are in, as the `agents` frame
 * lists them (`MachineAgent`). */
export type WallpaperBot = Pick<MachineAgent, "role" | "rightHand" | "look" | "locale">;

/** The agent the wallpaper is: its name and handle, and its bot. */
export type WallpaperAgent = Pick<AgentScope, "name" | "handle"> & WallpaperBot;

const W = DESKTOP_SIZE.width;
const H = DESKTOP_SIZE.height;
/** The counter's top: the identity's glass counter, as the look's picture has it, below where windows end. */
const COUNTER = 804;
/** The counter's own tone, where the signature sits (the look's picture there, pixel for pixel). */
const COUNTER_TONE = "#0E0E0E";
/** The signature (the Doug close up and "TALOS") in the look's picture: kept from it as it is. */
const SIGNATURE = { x: 24, y: 838, width: 176, height: 62 };
/** The identity's text on the stage, and the stage. */
const TEXT = "#F4F6F2";
const STAGE = "#0A0A0A";
/** The bot's box: 420 px, its body standing on the counter. */
const BOT = 420;

const n = (v: number) => Math.round(v * 100) / 100;

/**
 * How wide a text is, in ems, for a rough fit (Noto Sans Bold): wide scripts, their marks (Japanese's long "ー") and
 * emoji an em, capitals 0.7, a space 0.26.
 */
export const textEms = (text: string) =>
  [...text].reduce(
    (sum, ch) =>
      sum +
      (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\u3000-\u30ff]/u.test(
        ch,
      )
        ? 1
        : /\s/u.test(ch)
          ? 0.26
          : /\p{Lu}/u.test(ch)
            ? 0.7
            : 0.58),
    0,
  );

/** A text's size to fit `width`, between `min` and `max`. */
export const fitSize = (text: string, width: number, max: number, min: number) =>
  Math.max(min, Math.min(max, Math.floor(width / Math.max(1, textEms(text)))));

/** A text cut to `max` characters, with an ellipsis. */
const cut = (text: string, max: number) => {
  const chars = [...text.replace(/\s+/g, " ").trim()];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
};

/** "#rrggbb" → its channels. */
const rgb = (hex: string) => {
  const v = /^#([0-9a-f]{6})$/i.exec(hex)?.[1] ?? "9be22d";
  return [0, 2, 4].map((i) => Number.parseInt(v.slice(i, i + 2), 16)) as [number, number, number];
};

/**
 * The bot as one `<svg>` of the wallpaper, `size` wide, centered on `cx` and standing on `floor`: the kit's still
 * drawing, the same as the apps'. Where its body ends comes from its own figure (`corpo.caixa` through `quadro`).
 */
function botOn(agent: WallpaperAgent, cx: number, floor: number, size: number, id: string) {
  const bot = botDoAgente({
    name: agent.name ?? agent.handle,
    handle: agent.handle,
    role: agent.role ?? null,
    builtin: agent.rightHand ? "right_hand" : null,
    // Only what the app's look allows: anything else draws as no pick.
    look: agent.look ? normalizeAppearance(agent.look) : null,
  });
  const spec = kitFaceSpec(bot);
  const [, top, , height] = spec.corpo.caixa;
  const { k, cy } = spec.quadro;
  const bottom = (50 + (top + height - cy) * k) / 100;
  const y = floor - bottom * size;
  const svg = kitSvg(spec, { estado: "ok", size, claro: false, id });
  return {
    color: corDoBot(bot),
    /** Where the drawing's middle is, for the light behind it. */
    middle: y + size / 2,
    svg: svg.replace(
      /^<svg [^>]*>/,
      `<svg x="${n(cx - size / 2)}" y="${n(y)}" width="${size}" height="${size}" viewBox="0 0 100 100">`,
    ),
  };
}

/**
 * The wallpaper: the stage lit in the bot's color (a crown of light from above, an aura from where it stands, rings of
 * a halo behind it), a fine grid of dots fading out from it, the bot large and standing on the identity's glass
 * counter with its reflection in it, and over it whose computer this is: the line saying so in the agent's language
 * (`WALLPAPER_WORDS`) by a dot of its color, the name in the identity's text, its handle and role. The counter and the
 * signature are the look's (its picture's counter tone, its signature cut from it), below where maximized windows
 * end, so a window over the stage leaves them in place.
 */
export function wallpaperSvg(agent: WallpaperAgent, name: string): string {
  const cx = W / 2;
  const bot = botOn(agent, cx, COUNTER + 2, BOT, "bot");
  const mirror = botOn(agent, cx, COUNTER + 2, BOT, "mirror");
  const [r, g, b] = rgb(bot.color);
  const c = (a: number) => `rgba(${r},${g},${b},${a})`;
  const nameSize = fitSize(name, 1040, 88, 28);
  const words = WALLPAPER_WORDS[pageLocale(agent.locale)];
  const wordsSize = 20;
  const wordsSpacing = 0.22;
  // The line's width with its letter spacing, for the dot before it.
  const wordsW = (textEms(words) + [...words].length * wordsSpacing) * wordsSize;
  const below = [agent.handle ? `@${agent.handle}` : "", agent.role ? cut(agent.role, 64) : ""]
    .filter(Boolean)
    .join("  ·  ");
  const font = `font-family="Noto Sans, sans-serif" text-anchor="middle"`;
  const wordsY = 160;
  const nameY = wordsY + 30 + nameSize;
  const belowY = nameY + 44;
  const rings = [250, 330, 420, 520, 630];
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`,
    "<defs>",
    `<radialGradient id="crown" gradientUnits="userSpaceOnUse" cx="${cx}" cy="-220" r="760"><stop offset="0" stop-color="${c(0.22)}"/><stop offset="1" stop-color="${c(0)}"/></radialGradient>`,
    `<radialGradient id="aura" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${n(bot.middle + 60)}" r="620"><stop offset="0" stop-color="${c(0.42)}"/><stop offset="0.38" stop-color="${c(0.12)}"/><stop offset="1" stop-color="${c(0)}"/></radialGradient>`,
    `<radialGradient id="fade" gradientUnits="userSpaceOnUse" cx="${cx}" cy="${n(bot.middle)}" r="560"><stop offset="0" stop-color="#fff" stop-opacity="1"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>`,
    `<mask id="dotsFade"><rect width="${W}" height="${COUNTER}" fill="url(#fade)"/></mask>`,
    `<pattern id="dots" width="22" height="22" patternUnits="userSpaceOnUse"><circle cx="11" cy="11" r="1" fill="#fff" fill-opacity="0.13"/></pattern>`,
    `<linearGradient id="edge" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0.05"/><stop offset="0.5" stop-color="${c(1)}"/><stop offset="1" stop-color="#fff" stop-opacity="0.05"/></linearGradient>`,
    `<linearGradient id="reflect" gradientUnits="userSpaceOnUse" x1="0" y1="${COUNTER}" x2="0" y2="${COUNTER + 70}"><stop offset="0" stop-color="#fff" stop-opacity="0.22"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`,
    `<mask id="reflectFade"><rect y="${COUNTER}" width="${W}" height="${H - COUNTER}" fill="url(#reflect)"/></mask>`,
    `<filter id="soft" filterUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><feGaussianBlur stdDeviation="40"/></filter>`,
    `<filter id="glow" filterUnits="userSpaceOnUse" x="0" y="0" width="${W}" height="${H}"><feGaussianBlur stdDeviation="9"/></filter>`,
    `<clipPath id="stage"><rect width="${W}" height="${COUNTER}"/></clipPath>`,
    `<clipPath id="signature"><rect x="${SIGNATURE.x}" y="${SIGNATURE.y}" width="${SIGNATURE.width}" height="${SIGNATURE.height}"/></clipPath>`,
    "</defs>",
    `<rect width="${W}" height="${H}" fill="${STAGE}"/>`,
    `<rect width="${W}" height="${COUNTER}" fill="url(#crown)"/>`,
    `<rect width="${W}" height="${COUNTER}" fill="url(#aura)"/>`,
    `<rect width="${W}" height="${COUNTER}" fill="url(#dots)" mask="url(#dotsFade)"/>`,
    `<g clip-path="url(#stage)" fill="none">`,
    ...rings.map(
      (radius, i) =>
        `<circle cx="${cx}" cy="${n(bot.middle + 40)}" r="${radius}" stroke="${c(n(0.34 - i * 0.06))}" stroke-width="${i === 0 ? 1.6 : 1}"${i === 1 ? ' stroke-dasharray="2 7"' : ""}/>`,
    ),
    `<ellipse cx="${cx}" cy="${n(bot.middle + 30)}" rx="${BOT * 0.42}" ry="${BOT * 0.42}" fill="${c(0.3)}" filter="url(#soft)"/>`,
    `<ellipse cx="${cx}" cy="${COUNTER - 6}" rx="${BOT * 0.6}" ry="46" fill="${c(0.6)}" filter="url(#soft)"/>`,
    bot.svg,
    "</g>",
    // The counter: its glass, the bot's reflection in it, its light where the bot stands, its hairline lit in its color.
    `<rect y="${COUNTER}" width="${W}" height="${H - COUNTER}" fill="${COUNTER_TONE}"/>`,
    `<g mask="url(#reflectFade)"><g transform="translate(0 ${2 * COUNTER}) scale(1 -1)">${mirror.svg}</g></g>`,
    `<ellipse cx="${cx}" cy="${COUNTER + 4}" rx="${BOT * 0.5}" ry="16" fill="${c(0.35)}" filter="url(#glow)"/>`,
    `<rect x="0" y="${COUNTER}" width="${W}" height="1" fill="url(#edge)"/>`,
    `<image x="0" y="0" width="${W}" height="${H}" clip-path="url(#signature)" xlink:href="data:image/png;base64,${WALLPAPER_BASE64.replace(/\s/g, "")}"/>`,
    // Over the stage: whose computer this is, by a dot of its color; the name; its handle and role.
    `<circle cx="${n(cx - wordsW / 2 - 20)}" cy="${wordsY - 6}" r="9" fill="${c(0.5)}" filter="url(#glow)"/>`,
    `<circle cx="${n(cx - wordsW / 2 - 20)}" cy="${wordsY - 6}" r="4" fill="${bot.color}"/>`,
    `<text x="${n(cx + (wordsSpacing * wordsSize) / 2)}" y="${wordsY}" ${font} font-size="${wordsSize}" font-weight="700" letter-spacing="${n(wordsSpacing * wordsSize)}" fill="${TEXT}" fill-opacity="0.78">${xmlEscape(words)}</text>`,
    `<text x="${cx}" y="${n(nameY)}" ${font} font-size="${nameSize}" font-weight="700" letter-spacing="${n(nameSize * -0.03)}" fill="${TEXT}">${xmlEscape(name)}</text>`,
    ...(below
      ? [
          `<text x="${cx}" y="${n(belowY)}" ${font} font-size="20" fill="${TEXT}" fill-opacity="0.55">${xmlEscape(below)}</text>`,
        ]
      : []),
    "</svg>",
    "",
  ].join("\n");
}
