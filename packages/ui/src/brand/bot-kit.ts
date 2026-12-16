/**
 * Shared avatar kit 0.3 data and pure SVG fallback (docs/adr/doug-0083-bot-alive.md).
 *
 * One source of truth for the web (`BotVivo.tsx`) and the phone (`apps/mobile`): every team figure (`flor`,
 * `monitor-mesa`, `megafone`, `torre-xadrez`, `saco`, `chip`), the Doug (`doug`: green glass piece with the centered
 * black head), free figures and classic forms come straight from `talos-avatares.js` (`ficha`), with zero DOM
 * dependency.
 */

import { opcoesDoBot } from "./bot-options";
import type { KitFaceSpec, KitFoneSpec, KitPathBox } from "./bot-still";
import type { TALOSOpcoes } from "./talos-avatar.js";
import {
  type AcessorioDoKit,
  type EstadoDoKit,
  type FormaDoKit,
  ficha,
  mix,
  type OlhoDoKit,
  type OpcoesDoAvatar,
} from "./talos-avatares.js";

export { FIGURA_DA_FORMA, opcoesDoBot } from "./bot-options";
export * from "./bot-still";

export type { AcessorioDoKit, EstadoDoKit, FormaDoKit, OlhoDoKit, OpcoesDoAvatar };
export { mix };

interface RawRosto {
  tipo?: string;
  corpo?: KitPathBox;
  tela?: KitPathBox;
  x?: number;
  y?: number;
  dx?: number;
  ek?: number;
  olho?: OlhoDoKit | "doug";
  acessorio?: AcessorioDoKit | null;
  fone?: KitFoneSpec | null;
  quadro?: { k: number; cx: number; cy: number };
}

/**
 * Resolves the exact avatar kit 0.3 face geometry and colors for `bot` from `talos-avatares.js` (`ficha`).
 * Both Skia (live) and SVG (still fallback) draw from this same spec.
 */
export function kitFaceSpec(bot: TALOSOpcoes, classico = false): KitFaceSpec {
  const opcoes = opcoesDoBot(bot, classico);
  const f = ficha(opcoes);
  const r = f.rosto as RawRosto;
  const tipo = r.tipo === "cabeca" ? "cabeca" : "tela";
  const corpo = r.corpo ?? { d: "", caixa: [10, 10, 100, 100] as const };
  const foneRaw = r.fone ?? null;
  // Strip any trailing Z on the stroked headset arc so it stays an open arch.
  const fone = foneRaw ? { ...foneRaw, arco: foneRaw.arco.replace(/Z$/i, "") } : null;
  return {
    nome: f.nome,
    cor: f.cor,
    tipo,
    corpo,
    tela: tipo === "tela" ? (r.tela ?? null) : null,
    x: r.x ?? 60,
    y: r.y ?? 66,
    dx: r.dx ?? 14.5,
    ek: r.ek ?? 1,
    olho: r.olho ?? (tipo === "cabeca" ? "doug" : "pilula"),
    acessorio: r.acessorio ?? null,
    fone,
    quadro: r.quadro ?? { k: 0.8, cx: 60, cy: 60 },
  };
}
