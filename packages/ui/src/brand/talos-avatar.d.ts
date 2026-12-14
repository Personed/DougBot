/** Types for talos-avatar.js, the TALOS identity's avatar drawer (SVG by code, no images). */

import type { FiguraLivre, MaterialDoKit } from "./talos-avatares.js";

export type TALOSNome = "doug" | "rosa" | "sony" | "mark" | "chess" | "kiara" | "junin";
export type TALOSEstado = "ok" | "trabalhando" | "pedindo" | "terminou" | "dormindo";
export type TALOSForma = "petala" | "monitor" | "quadrado" | "torre" | "moeda" | "hexagono" | "squircle";
export type TALOSOlhos = "pilula" | "largo" | "meia" | "ponto";
export type TALOSAcessorio = "fone" | "gravata" | "chaves";
/** A look the Doug holds still (his eyes only): the faces of the app icon. */
export type TALOSOlhar =
  | "normal"
  | "feliz"
  | "piscando"
  | "surpreso"
  | "desconfiado"
  | "triste"
  | "bravo"
  | "de-lado"
  | "pra-cima"
  | "rindo"
  | "dormindo"
  /** No eyes: the head alone, for the apps' animated faces that draw the eyes over it. */
  | "sem-olhos";

export interface TALOSOpcoes {
  bot?: TALOSNome;
  estado?: TALOSEstado;
  /** The Doug only: what his eyes do, instead of what his state gives them (the state still dims him asleep). */
  olhar?: TALOSOlhar;
  /** Size in px: below 60 the Doug's head fills his piece of glass (unless `perto` says). */
  tamanho?: number;
  perto?: boolean;
  /** The light on the floor (off below 44 px and on light grounds). */
  brilho?: boolean;
  /** The Doug only: `false` draws his head alone, without the piece of green glass around it. */
  peca?: boolean;
  /**
   * The Doug's head alone: green glass with ink eyes ("vidro", the default), black with white eyes ("preto"), or one
   * flat colour (`cor`) with the eyes cut out of it ("chapado": a glyph a system tints, a stamp). In his piece,
   * "chapado" draws the piece, the head and the eyes in flat colours, with no light and no filter: a few hundred
   * bytes, for a page that has to stay small.
   */
  material?: "vidro" | "preto" | "chapado";
  forma?: TALOSForma;
  /**
   * A free figure of the avatar kit (`talos-avatares.js`), drawn instead of `forma` by the kit (`kitFaceSpec`,
   * `stillFaceSpec`). This SVG drawer doesn't know them and keeps drawing `forma`.
   */
  figura?: FiguraLivre;
  /**
   * The avatar kit's material for this bot (glass, plush or flat), the one its look picked: read by the kit's drawing
   * (`BotVivo`, the still portrait). This SVG drawer doesn't know it (its own `material` is the Doug's head).
   */
  materialDoKit?: MaterialDoKit;
  cor?: string;
  olhos?: TALOSOlhos;
  acessorio?: TALOSAcessorio;
  sorriso?: boolean;
  y?: number;
  titulo?: string;
  /** Prefix of the SVG's inner ids: unique per drawing on a page. */
  id?: string;
}

export interface TALOSFicha {
  nome: string;
  papel: string;
  cor: string;
  forma: TALOSForma | "cabeca";
  olhos?: TALOSOlhos;
  acessorio?: TALOSAcessorio;
  y?: number;
  dx?: number;
}

export interface TALOSApi {
  avatar(opcoes?: TALOSOpcoes): string;
  montar(onde?: ParentNode): void;
  ficha(opcoes: TALOSOpcoes): TALOSFicha & TALOSOpcoes;
  mix(a: string, b: string, t: number): string;
  TIME: Record<TALOSNome, TALOSFicha>;
  ORDEM: TALOSNome[];
  CORPOS: Record<TALOSForma, string>;
  VISORES: Record<TALOSForma, string>;
  /** The Doug's piece of glass and, inside it, his head: both in the 120 × 120 frame. */
  QUADRO: string;
  CABECA: string;
  versao: string;
}

declare const TALOS: TALOSApi;
export default TALOS;
