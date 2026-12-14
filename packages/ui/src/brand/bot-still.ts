/**
 * The avatar kit's faces drawn still, as SVG, without the kit itself (docs/adr/doug-0083-bot-alive.md): the same
 * figures (`bot-figures.gen.ts`), colors and eyes as the living bodies, light enough for the app's first paint. The web
 * (`BotFace`) and the phone (through `bot-kit.ts`) draw from it, so a still face and a living one are the same bot.
 */
import {
  ACESSORIOS_DA_FIGURA,
  ACESSORIOS_DA_FORMA,
  ROSTOS_DAS_FIGURAS,
  ROSTOS_DAS_FORMAS,
  ROSTOS_DO_TIME,
} from "./bot-figures.gen";
import TALOS, { type TALOSOpcoes } from "./talos-avatar.js";
import type { AcessorioDoKit, EstadoDoKit, OlhoDoKit } from "./talos-avatares.js";

const mix = TALOS.mix;
/** The kit's own ink, white and Doug's head (`talos-avatares.js`; `bot-still.test.ts` holds them equal). */
export const TINTA = "#0A0A0A";
export const BRANCO = "#FAFAFA";
export const CABECA =
  "M24 74C24 92 34 102 52 102H68C86 102 96 92 96 74V52C96 34 86 21.5 70 21C59 20.6 50.5 24.2 45.6 30.2C43.2 33.2 44.6 37.6 48.6 37.8C51.2 37.9 52.9 36.7 54.5 36.3C56.1 35.9 56.9 36.9 56.4 38.4C55 42 50.4 44.1 43.6 44.9C31.8 46.6 24 54.5 24 66Z";

/** Graphite contrast color used for accessories (headset) on a light ground, matching `talos-avatares.js`. */
export const GRAFITE = "#17181A";
/** Under this box size (px/pt), the Doug's head fills his green piece (`LUGAR.perto`). */
export const PERTO_PX = 60;

/** The Doug's eye centers in the head's 120-box coordinates (`OLHOS_DO_DOUG` in `talos-avatares.js`). */
export const OLHOS_DO_DOUG = { x: [46.6, 73.2] as const, y: 69.6 };

/** The Doug's head placement inside his green piece (`LUGAR` in `talos-avatares.js`). */
export const LUGAR_DO_DOUG = {
  longe: { k: 0.806, y: 58.6 },
  perto: { k: 0.96, y: 60.4 },
} as const;

/** Classic headset paths in 120-box coordinates (`FONE` in `talos-avatares.js`). */
export const FONE_CLASSICO = {
  arco: "M8 62V54C8 28 30 9 60 9C90 9 112 28 112 54V62",
  conchas: [
    "M8 54H8A7.5 7.5 0 0 1 15.5 61.5V80.5A7.5 7.5 0 0 1 8 88H8A7.5 7.5 0 0 1 0.5 80.5V61.5A7.5 7.5 0 0 1 8 54Z",
    "M112 54H112A7.5 7.5 0 0 1 119.5 61.5V80.5A7.5 7.5 0 0 1 112 88H112A7.5 7.5 0 0 1 104.5 80.5V61.5A7.5 7.5 0 0 1 112 54Z",
  ] as readonly string[],
  caixa: [0.5, 6, 119, 82] as readonly number[],
  traco: 5.4,
};

/** Classic tie paths in 120-box coordinates (`GRAVATA` in `talos-avatares.js`). */
export const GRAVATA_CLASSICA = {
  camisa: "M37 86.5H83L60 114Z",
  gola: "M37 86.5L60 114L83 86.5",
  no: "M55.8 88H64.2L62.5 94.4L65.6 104.6L60 110.4L54.4 104.6L57.5 94.4Z",
} as const;

export interface KitPathBox {
  d: string;
  caixa: readonly [number, number, number, number];
}

export interface KitFoneSpec {
  arco: string;
  conchas: readonly string[];
  caixa: readonly number[];
  traco: number;
}

export interface KitFaceSpec {
  nome: string;
  cor: string;
  tipo: "cabeca" | "tela";
  corpo: KitPathBox;
  tela: KitPathBox | null;
  x: number;
  y: number;
  dx: number;
  ek: number;
  olho: OlhoDoKit | "doug";
  acessorio: AcessorioDoKit | null;
  fone: KitFoneSpec | null;
  quadro: { k: number; cx: number; cy: number };
}

/** The face of `bot`, as the kit draws it: the same answer as `kitFaceSpec`, without loading the kit. */
export function stillFaceSpec(bot: TALOSOpcoes): KitFaceSpec {
  if (bot.bot) return ROSTOS_DO_TIME[bot.bot];
  const forma = bot.forma ?? "squircle";
  const base = bot.figura ? ROSTOS_DAS_FIGURAS[bot.figura] : ROSTOS_DAS_FORMAS[forma];
  const aceitos = bot.figura ? ACESSORIOS_DA_FIGURA[bot.figura] : ACESSORIOS_DA_FORMA[forma];
  const pedido = bot.acessorio;
  return {
    ...base,
    cor: bot.cor ?? base.cor,
    olho: bot.olhos ?? base.olho,
    acessorio: pedido && aceitos.includes(pedido) ? pedido : base.acessorio,
  };
}

/** Converts `#rrggbb` + alpha (0..1) into an `rgba(...)` string. */
export function rgbaHex(hex: string, alpha: number): string {
  let s = hex.replace("#", "");
  if (s.length === 3) s = s.replace(/(.)/g, "$1$1");
  const v = Number.parseInt(s, 16);
  const r = (v >> 16) & 255;
  const g = (v >> 8) & 255;
  const b = v & 255;
  return `rgba(${r},${g},${b},${Math.round(alpha * 1000) / 1000})`;
}

export interface KitPalette {
  /** Base body color (dimmed toward `#2E3136` when sleeping, matching `talos-avatares.js`). */
  cor: string;
  /** Eye / detail ink (`#0A0A0A`, dimmed when sleeping). */
  tinta: string;
  /** White highlights (`#FAFAFA`, dimmed when sleeping). */
  branco: string;
  /** Headset contrast color (white on dark ground, graphite on light ground). */
  contraste: string;
  /** Flat frosted plate tint (`chapado`). */
  telaChapada: string;
  /** Glass body gradient stops `[top, mid, bottom]`. */
  corpoStops: readonly [string, string, string];
  /** Glass frosted plate base gradient `[top, mid, bottom]`. */
  telaStops: readonly [string, string, string];
  /** Frosted plate ice tint color and top/bottom alphas. */
  gelo: { cor: string; top: number; bottom: number };
  /** Frosted plate bevel rim alphas `[0, 0.35, 0.7, 1]`. */
  bordaAlphas: readonly [number, number, number, number];
  /** Drop shadow color + alpha under the plate. */
  sombra: { cor: string; alpha: number };
  /** Doug's glossy head gradient stops `[0, 0.55, 0.82, 1]`. */
  cabecaStops: readonly [string, string, string, string];
  /** Doug's eye fill color. */
  olhoDoug: string;
  /** Doug's head bounce highlight strength (0 when sleeping, 1 awake). */
  luz: number;
}

/** Computes the exact kit 0.3 glass and flat palette for a base color, sleeping amount (`0..1`) and ground theme. */
export function kitPalette(corBase: string, dormindo: boolean, claro: boolean): KitPalette {
  const s = dormindo ? 1 : 0;
  const cor = mix(corBase, "#2E3136", 0.42 * s);
  const tinta = mix(TINTA, "#2E3136", 0.2 * s);
  const branco = mix(BRANCO, "#9CA0A6", s);
  const contraste = claro ? mix(GRAFITE, "#454950", s) : mix(BRANCO, "#9CA0A6", s);
  const telaChapada = mix(cor, "#ffffff", 0.62 + (0.12 - 0.62) * s);
  const geloCor = mix(mix(cor, "#ffffff", 0.84), "#ffffff", s);
  const volta = mix(mix(mix(cor, "#000000", 0.8), "#09090A", 0.4), "#08080A", s);
  return {
    cor,
    tinta,
    branco,
    contraste,
    telaChapada,
    corpoStops: [mix(cor, "#ffffff", 0.24 - 0.16 * s), cor, mix(cor, "#000000", 0.38)],
    telaStops: [mix(cor, "#ffffff", 0.3 + (0.05 - 0.3) * s), cor, mix(cor, "#000000", 0.4 + (0.3 - 0.4) * s)],
    gelo: { cor: geloCor, top: 0.56 + (0.07 - 0.56) * s, bottom: 0.2 + (0.03 - 0.2) * s },
    bordaAlphas: [0.95 + (0.3 - 0.95) * s, 0.16, 0.05, 0.5 + (0.12 - 0.5) * s],
    sombra: { cor: mix(cor, "#000000", 0.74), alpha: 0.44 + (0.3 - 0.44) * s },
    cabecaStops: [mix("#0D0D0F", "#121315", s), "#09090A", volta, mix(mix(cor, "#000000", 0.64), "#08080A", s)],
    olhoDoug: mix("#ffffff", mix(corBase, "#2E3136", 0.42), s),
    luz: 1 - s,
  };
}

/** Builds the `< >` braces SVG path on the frosted plate for `acessorio === "chaves"`. */
export function chavesPathD(x: number, y: number, dx: number, ek: number): string {
  const n = (v: number) => Math.round(v * 100) / 100;
  return [-1, 1]
    .map(
      (s) =>
        `M${n(x + s * (dx + 11 * ek))} ${n(y - 5.6 * ek)}L${n(x + s * (dx + 15.5 * ek))} ${n(y)}L${n(x + s * (dx + 11 * ek))} ${n(y + 5.6 * ek)}`,
    )
    .join("");
}

/** Static eye SVG fragment for `kitSvg` matching the exact kit 0.3 eye shapes for every state. */
function staticEyeSvg(
  nome: OlhoDoKit | "doug",
  x: number,
  y: number,
  ek: number,
  estado: EstadoDoKit,
  ink: string,
): string {
  const n = (v: number) => Math.round(v * 100) / 100;
  // Static pose offsets matching `talos-avatares.js` states.
  let gx = 0;
  let gy = 0;
  let squint = 0;
  if (estado === "pensando") {
    gx = 0.55;
    gy = -0.8;
    squint = 0.25;
  } else if (estado === "trabalhando") {
    gx = 0.25;
    gy = 0.2;
    squint = 0.75;
  } else if (estado === "pedindo") {
    gx = 0;
    gy = -1;
  }
  const mult = nome === "doug" ? 1.1 : ek;
  const cx = x + gx * 3.4 * mult;
  const cy = y + gy * 2.4 * mult;

  if (estado === "terminou") {
    if (nome === "doug") {
      return `<path d="M${n(cx - 7.4)} ${n(cy + 4.4)}Q${n(cx)} ${n(cy - 10.8)} ${n(cx + 7.4)} ${n(cy + 4.4)}" fill="none" stroke="${ink}" stroke-width="5.8" stroke-linecap="round"/>`;
    }
    return `<path d="M${n(cx - 6 * ek)} ${n(cy + 3 * ek)}Q${n(cx)} ${n(cy - 7 * ek)} ${n(cx + 6 * ek)} ${n(cy + 3 * ek)}" fill="none" stroke="${ink}" stroke-width="${n(4.4 * ek)}" stroke-linecap="round"/>`;
  }
  if (estado === "dormindo") {
    if (nome === "doug") {
      return `<rect x="${n(cx - 9)}" y="${n(cy + 1.3 - 3.4)}" width="18" height="6.8" rx="3.4" fill="${ink}"/>`;
    }
    return `<path d="M${n(cx - 6 * ek)} ${n(cy - 1 * ek)}Q${n(cx)} ${n(cy + 6 * ek)} ${n(cx + 6 * ek)} ${n(cy - 1 * ek)}" fill="none" stroke="${ink}" stroke-width="${n(4 * ek)}" stroke-linecap="round"/>`;
  }

  const open = Math.max(0.09, 1 - 0.4 * squint);
  if (nome === "doug") {
    const w = 11;
    const h = Math.max(6.8, 20.8 * open);
    const dy = 1.3 * Math.min(1, (1 - open) / 0.3);
    const giro = open > 0.72 ? -5 : 0;
    const rot = giro ? ` transform="rotate(${giro} ${n(cx)} ${n(cy + dy)})"` : "";
    return `<rect x="${n(cx - w / 2)}" y="${n(cy + dy - h / 2)}" width="${n(w)}" height="${n(h)}" rx="${n(Math.min(w, h) / 2)}" fill="${ink}"${rot}/>`;
  }
  if (nome === "meia" && open > 0.85) {
    const r = 7.3 * ek;
    const top = cy - 3.8 * ek;
    return `<path d="M${n(cx - r)} ${n(top)}H${n(cx + r)}V${n(cy)}A${n(r)} ${n(r)} 0 0 1 ${n(cx - r)} ${n(cy)}Z" fill="${ink}"/>`;
  }
  const style =
    nome === "largo"
      ? { w: 14, h: 8, hf: 3.4 }
      : nome === "ponto"
        ? { w: 10, h: 10, hf: 3.6 }
        : nome === "meia"
          ? { w: 13, h: 11.1, hf: 3.6 }
          : { w: 8, h: 14, hf: 3.6 };
  const w = style.w * ek;
  const h = Math.max(style.hf, style.h * open) * ek;
  return `<rect x="${n(cx - w / 2)}" y="${n(cy - h / 2)}" width="${n(w)}" height="${n(h)}" rx="${n(Math.min(w, h) / 2)}" fill="${ink}"/>`;
}

/**
 * Renders the avatar kit 0.3 figure as a crisp static SVG (used for still/budget-overflow/tiny faces on mobile so
 * still and live faces share the exact same silhouette, frosted plate, Doug head, colors, and eyes).
 */
export function kitSvg(
  spec: KitFaceSpec,
  opts: { estado: EstadoDoKit; size: number; claro: boolean; id: string; chapado?: boolean; omitEyes?: boolean },
): string {
  const n = (v: number) => Math.round(v * 100) / 100;
  const { estado, size, claro, id, chapado = false, omitEyes = false } = opts;
  const pal = kitPalette(spec.cor, estado === "dormindo", claro);
  const q = spec.quadro;
  const tx = n(50 - q.cx * q.k);
  const ty = n(50 - q.cy * q.k);
  const fone = spec.acessorio === "fone" ? (spec.fone ?? FONE_CLASSICO) : null;
  const defs: string[] = [];
  const parts: string[] = [];

  // Glass body gradient + rim highlight
  if (!chapado) {
    defs.push(
      `<linearGradient id="${id}b" x1="20%" y1="5%" x2="80%" y2="95%">` +
        `<stop offset="0%" stop-color="${pal.corpoStops[0]}"/>` +
        `<stop offset="42%" stop-color="${pal.corpoStops[1]}"/>` +
        `<stop offset="100%" stop-color="${pal.corpoStops[2]}"/>` +
        `</linearGradient>`,
      `<linearGradient id="${id}r" x1="15%" y1="8%" x2="85%" y2="92%">` +
        `<stop offset="0%" stop-color="#ffffff" stop-opacity="${n(pal.bordaAlphas[0])}"/>` +
        `<stop offset="35%" stop-color="#ffffff" stop-opacity="${n(pal.bordaAlphas[1])}"/>` +
        `<stop offset="70%" stop-color="#ffffff" stop-opacity="${n(pal.bordaAlphas[2])}"/>` +
        `<stop offset="100%" stop-color="#ffffff" stop-opacity="${n(pal.bordaAlphas[3])}"/>` +
        `</linearGradient>`,
      `<clipPath id="${id}cb"><path d="${spec.corpo.d}"/></clipPath>`,
    );
  }

  // Headset arch behind body
  if (fone) {
    parts.push(
      `<path d="${fone.arco}" fill="none" stroke="${pal.contraste}" stroke-width="${n(fone.traco)}" stroke-linecap="round"/>`,
    );
  }

  // Body shell
  parts.push(`<path d="${spec.corpo.d}" fill="${chapado ? pal.cor : `url(#${id}b)`}"/>`);
  if (!chapado) {
    parts.push(
      `<path d="${spec.corpo.d}" fill="none" stroke="url(#${id}r)" stroke-width="3.2" clip-path="url(#${id}cb)"/>`,
    );
  }

  if (spec.tipo === "cabeca") {
    // The Doug: black head centered inside his green glass piece (`LUGAR.perto` under 60 px).
    const perto = size > 0 && size < PERTO_PX;
    const l = perto ? LUGAR_DO_DOUG.perto : LUGAR_DO_DOUG.longe;
    const htx = n(60 - 60 * l.k);
    const hty = n(l.y - 61.5 * l.k);
    if (!chapado) {
      defs.push(
        `<linearGradient id="${id}h" x1="0%" y1="18%" x2="0%" y2="100%">` +
          `<stop offset="0%" stop-color="${pal.cabecaStops[0]}"/>` +
          `<stop offset="55%" stop-color="${pal.cabecaStops[1]}"/>` +
          `<stop offset="82%" stop-color="${pal.cabecaStops[2]}"/>` +
          `<stop offset="100%" stop-color="${pal.cabecaStops[3]}"/>` +
          `</linearGradient>`,
        `<radialGradient id="${id}hs" cx="48%" cy="22%" r="36%">` +
          `<stop offset="0%" stop-color="#ffffff" stop-opacity="${n(0.2 * pal.luz)}"/>` +
          `<stop offset="50%" stop-color="#ffffff" stop-opacity="${n(0.06 * pal.luz)}"/>` +
          `<stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>` +
          `</radialGradient>`,
        `<clipPath id="${id}ch"><path d="${CABECA}"/></clipPath>`,
      );
    }
    const eyes = omitEyes
      ? ""
      : OLHOS_DO_DOUG.x.map((ex) => staticEyeSvg("doug", ex, OLHOS_DO_DOUG.y, 1, estado, pal.olhoDoug)).join("");
    const sheen =
      !chapado && pal.luz > 0.02
        ? `<rect x="10" y="10" width="100" height="70" fill="url(#${id}hs)" clip-path="url(#${id}ch)"/>`
        : "";
    parts.push(
      `<g transform="translate(${htx} ${hty}) scale(${l.k})">` +
        `<path d="${CABECA}" fill="${chapado ? TINTA : `url(#${id}h)`}"/>` +
        sheen +
        eyes +
        `</g>`,
    );
  } else if (spec.tela) {
    // Frosted plate (`tela`)
    if (chapado) {
      parts.push(`<path d="${spec.tela.d}" fill="${pal.telaChapada}"/>`);
    } else {
      defs.push(
        `<linearGradient id="${id}tb" x1="22%" y1="5%" x2="78%" y2="96%">` +
          `<stop offset="0%" stop-color="${pal.telaStops[0]}"/>` +
          `<stop offset="40%" stop-color="${pal.telaStops[1]}"/>` +
          `<stop offset="100%" stop-color="${pal.telaStops[2]}"/>` +
          `</linearGradient>`,
        `<linearGradient id="${id}ti" x1="0%" y1="0%" x2="0%" y2="100%">` +
          `<stop offset="0%" stop-color="${pal.gelo.cor}" stop-opacity="${n(pal.gelo.top)}"/>` +
          `<stop offset="100%" stop-color="${pal.gelo.cor}" stop-opacity="${n(pal.gelo.bottom)}"/>` +
          `</linearGradient>`,
        `<clipPath id="${id}ct"><path d="${spec.tela.d}"/></clipPath>`,
      );
      parts.push(
        `<path d="${spec.tela.d}" transform="translate(0 2.4)" fill="${pal.sombra.cor}" opacity="${n(pal.sombra.alpha * 0.45)}"/>`,
        `<path d="${spec.tela.d}" fill="url(#${id}tb)"/>`,
        `<path d="${spec.tela.d}" fill="url(#${id}ti)"/>`,
        `<path d="${spec.tela.d}" fill="none" stroke="url(#${id}r)" stroke-width="2.6" clip-path="url(#${id}ct)"/>`,
      );
    }

    // Eyes
    if (!omitEyes) {
      const eyes = [spec.x - spec.dx, spec.x + spec.dx]
        .map((ex) => staticEyeSvg(spec.olho, ex, spec.y, spec.ek, estado, pal.tinta))
        .join("");
      parts.push(eyes);
    }

    // Braces accessory on the plate
    if (spec.acessorio === "chaves") {
      parts.push(
        `<path d="${chavesPathD(spec.x, spec.y, spec.dx, spec.ek)}" fill="none" stroke="${pal.tinta}" stroke-width="${n(3.2 * spec.ek)}" stroke-linecap="round" stroke-linejoin="round"/>`,
      );
    }

    // Headset earcups in front
    if (fone) {
      for (const concha of fone.conchas) {
        parts.push(`<path d="${concha}" fill="${pal.contraste}"/>`);
      }
    }

    // Classic tie
    if (spec.acessorio === "gravata") {
      parts.push(
        `<g clip-path="url(#${id}cb)">` +
          `<path d="${GRAVATA_CLASSICA.camisa}" fill="${pal.branco}"/>` +
          `<path d="${GRAVATA_CLASSICA.no}" fill="${pal.tinta}" stroke="${pal.tinta}" stroke-width="1.4" stroke-linejoin="round"/>` +
          `</g>`,
      );
    }
  }

  // Asking (`pedindo`): white-in-black seal at (103, 17)
  if (estado === "pedindo" && !omitEyes) {
    parts.push(`<circle cx="103" cy="17" r="11" fill="${TINTA}"/><circle cx="103" cy="17" r="7.4" fill="#ffffff"/>`);
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" aria-hidden="true" focusable="false">` +
    (defs.length > 0 ? `<defs>${defs.join("")}</defs>` : "") +
    `<g transform="translate(${tx} ${ty}) scale(${q.k})">${parts.join("")}</g>` +
    `</svg>`
  );
}
