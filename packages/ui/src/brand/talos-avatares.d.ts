/**
 * Types for the TALOS avatar kit (talos-avatares.js): the team's bots and the free figures, alive on a canvas.
 * The body's volume, its material and its motion come from Open Bot Avatar 0.5.1 (MIT, bundled in the file); the
 * face is the brand's (the frosted plate, the ink eyes, the trade details, the Doug's black head), drawn by the kit.
 */

/** The team's bots. */
export type BotDoTime = "doug" | "rosa" | "sony" | "mark" | "chess" | "kiara" | "junin";

/** The team's figures: each bot is the object of its trade. The Doug keeps his own piece (`doug`). */
export type FiguraDoTime = "flor" | "monitor-mesa" | "megafone" | "torre-xadrez" | "saco" | "chip";

/** The free figures, for agents outside the team. */
export type FiguraLivre =
  | "balao"
  | "lampada"
  | "foguete"
  | "nuvem"
  | "cadeado"
  | "trofeu"
  | "lupa"
  | "engrenagem"
  | "casa"
  | "calendario"
  | "camera"
  | "coracao"
  | "estrela"
  | "gato"
  | "xicara"
  | "maleta"
  | "chama"
  | "diamante"
  | "pino"
  | "sino";

/** The forms of the SVG drawer (talos-avatar.js), kept in the kit. `monitor-fone` is the monitor with the headset. */
export type FormaClassica =
  | "squircle"
  | "petala"
  | "monitor"
  | "monitor-fone"
  | "quadrado"
  | "torre"
  | "moeda"
  | "hexagono";

export type FormaDoKit = "doug" | FiguraDoTime | FiguraLivre | FormaClassica;
export type OlhoDoKit = "pilula" | "largo" | "meia" | "ponto";
export type AcessorioDoKit = "fone" | "gravata" | "chaves";
export type MaterialDoKit = "vidro" | "pelucia" | "chapado";
export type EstadoDoKit = "ok" | "pensando" | "trabalhando" | "pedindo" | "terminou" | "dormindo";
export type FundoDoKit = "claro" | "escuro";

export interface OpcoesDoAvatar {
  /** A bot of the team, by name: its figure, color and eyes come with it. */
  bot?: BotDoTime | undefined;
  /** A form by id (a figure or a classic form). Left out: the bot's figure, or `squircle`. */
  forma?: FormaDoKit | undefined;
  /** A bot of the team in the form it had in the SVG drawer, with its trade detail (the tie, the braces). */
  classico?: boolean | undefined;
  /** Any hex color. Left out: the bot's, or the first free color. */
  cor?: string | undefined;
  olho?: OlhoDoKit | undefined;
  /**
   * A figure only takes the detail it brings (the headset on `monitor-mesa`) and the braces. `null` takes the
   * detail away. The tie only exists on the classic forms.
   */
  acessorio?: AcessorioDoKit | null | undefined;
  /** `vidro` by default. `vidro` and `pelucia` need WebGL2: without it the avatar falls back to `chapado` by itself. */
  material?: MaterialDoKit | undefined;
  /**
   * The ground behind the avatar: what is white and stands outside the body (the headset) turns graphite on a
   * light ground. Left out: the kit reads the first solid background behind the element, again every 700 ms.
   */
  fundo?: FundoDoKit | undefined;
  estado?: EstadoDoKit | undefined;
  /** The eyes follow the pointer. */
  seguir?: boolean | undefined;
  /** Where the eyes look, each axis from -1 to 1. Wins over `seguir`. */
  olharPara?: { x: number; y: number } | null | undefined;
  /** A still portrait: no motion at all. */
  parado?: boolean | undefined;
  /** Reduced motion. Left out: the system's setting (`prefers-reduced-motion`). */
  reduzir?: boolean | undefined;
  /** The Doug's head fills the piece. Left out: under 60 px it does, as in the SVG drawer. */
  perto?: boolean | undefined;
  /** The body's thickness, 0 to 14. Left out: the form's own, per material. */
  profundidade?: number | undefined;
  /** What a screen reader says (`role="img"`). `""` hides the avatar from it. Left out: the bot's name. */
  rotulo?: string | undefined;
}

export interface AvatarVivo {
  /** Merges the new options into the current ones: a key left out keeps its value, `undefined` clears it. */
  atualizar(novo: OpcoesDoAvatar): void;
  /** Stops the drawing, the observers and the pointer tracking, and empties the element. */
  destruir(): void;
}

/**
 * A living avatar inside `host`, a square element with a size of its own: the avatar takes its width and redraws
 * when it changes. Every avatar on the page shares one animation loop; off screen it only redraws after a change.
 * Safe to import without a DOM (nothing runs until this is called).
 */
export function montarAvatar(host: HTMLElement, opcoes?: OpcoesDoAvatar): AvatarVivo;

/**
 * The size an avatar starts at in `host`: its width as laid out now (positive), else 0 until the observer says it. Read
 * when it mounts, so the first frame is drawn at once instead of after the observer's first answer.
 */
export function tamanhoInicial(host: { clientWidth: number }): number;

/** `claro` or `escuro`: the first solid background behind the element, else the page's color scheme. */
export function fundoDe(el: Element): FundoDoKit;

/** A form of the kit: the body for the engine and the face for the kit's own drawing. */
export interface FormaDados {
  id: FormaDoKit;
  nome: string;
  familia: "figura" | "doug" | "classica";
  /** What a figure was drawn for ("Design", "Atendimento", "Vendas"). */
  serve?: string;
  /** The body's outline in the engine's frame, 0 0 100 100. */
  caminho: string;
  olhos: { x: number; y: number; spacing: number; scale: number };
  /** The body's thickness per material. */
  fundo: Record<MaterialDoKit, number>;
  rosto: Record<string, unknown>;
}

/** Who is who in the team: the figure (`avatar`), the form it had in the SVG drawer (`classica`), color and eyes. */
export interface BotDados {
  bot: BotDoTime;
  nome: string;
  papel: string;
  avatar: FormaDoKit;
  classica: FormaDoKit;
  cor: string;
  olho: OlhoDoKit | "doug";
  naClassica?: { acessorio?: AcessorioDoKit; dx?: number };
}

/** Every form: the 26 figures, then the Doug and the eight classic forms. */
export const FORMAS: FormaDados[];
export const FIGURAS: FormaDados[];
export const FIGURAS_DO_TIME: FormaDados[];
export const FIGURAS_LIVRES: FormaDados[];
export const TIME: BotDados[];
/** What a free bot is made of: the free figures, the classic forms, the free colors and the four eyes. */
export const LIVRES: { formas: FiguraLivre[]; classicas: FormaClassica[]; cores: string[]; olhos: OlhoDoKit[] };

/** The app's agent states (Avatar.tsx: AgentState) as the kit's. */
export const DO_APP: {
  idle: "ok";
  thinking: "pensando";
  writing: "trabalhando";
  waiting: "pedindo";
  sleeping: "dormindo";
};

/** The engine inside the file. */
export const MOTOR: { pacote: string; versao: string; base: string };

/** Who an avatar is, resolved: name, color, the engine's definition and the face. */
export function ficha(opcoes: OpcoesDoAvatar): {
  nome: string;
  cor: string;
  definicao: unknown;
  fundo: Record<MaterialDoKit, number>;
  rosto: Record<string, unknown>;
};
/** A form's definition in the engine's format, checked once. Throws on an unknown id. */
export function definicaoDe(id: FormaDoKit): {
  definicao: unknown;
  rosto: Record<string, unknown>;
  fundo: Record<MaterialDoKit, number>;
  familia: FormaDados["familia"];
};

// The drawer's own numbers and pieces, exposed for tools (a board, a generator). The app does not need them.
export const MATERIAIS: Record<MaterialDoKit, unknown>;
export const ESTADOS: Record<EstadoDoKit, unknown>;
export const PENSANDO: unknown;
export const TRABALHANDO: unknown;
export const PEDINDO: unknown;
export const TERMINOU: unknown;
export const DORMINDO: unknown;
/** The glass shells and the frosted plates of the classic forms, in the drawer's frame of 120. */
export const CASCAS: Record<string, string>;
export const TELAS: Record<string, string>;
/** The eyes' height on each plate. */
export const ALTURA: Record<string, number>;
/** The Doug's head. */
export const CABECA: string;
export const ESTILOS: Record<OlhoDoKit | "doug", unknown>;
export const TINTA: string;
export const BRANCO: string;
export function mix(a: string, b: string, t: number): string;
export function contornoDoOlho(
  nome: OlhoDoKit | "doug",
  x: number,
  y: number,
  pose?: { aberto?: number; arco?: number; fenda?: number },
): unknown;
