/**
 * Mobile bridge to the shared TALOS avatar identity (`@talos/ui/brand/talos-time` and
 * `@talos/ui/brand/bot-kit`): zero copied team/trade tables, so every agent resolves to the exact same avatar kit
 * 0.3 figure, color, eyes, and accessories on web, Mac, and phone (docs/adr/doug-0083-bot-alive.md).
 *
 * Pure (no React Native): unit-tested.
 */
import {
  AGENT_FIGURES,
  AGENT_MATERIALS,
  type AgentAccessory,
  type AgentAppearance,
  type AgentColor,
  type AgentEyes,
  type AgentFigure,
  type AgentMaterial,
  type AgentShape,
} from "@talos/tokens/look";
import { type EstadoDoKit, kitFaceSpec, kitSvg } from "@talos/ui/brand/bot-kit";
import TALOS, { type TALOSEstado, type TALOSOpcoes } from "@talos/ui/brand/talos-avatar";
import {
  BOTS_DO_TIME,
  botDoAgente as botDoAgenteUi,
  CORES_LIVRES,
  corDoBot,
  OFICIOS,
} from "@talos/ui/brand/talos-time";

export type { EstadoDoKit, TALOSEstado, TALOSOpcoes };
export { BOTS_DO_TIME, CORES_LIVRES, corDoBot, OFICIOS, TALOS };

const FORMAS: readonly string[] = ["squircle", "quadrado", "petala", "monitor", "torre", "moeda", "hexagono"];

/** What an agent's bot is drawn from on mobile (optional `name` and fallback `id` for preview/sample looks). */
export interface AgenteParaBot {
  name?: string | null;
  handle?: string | null;
  role?: string | null;
  /** `right_hand`: the team's right hand (ADR 0137), the Doug whatever its name. */
  builtin?: string | null;
  /** When there is no name (a look being picked, a sample): a steady key for the free bot. */
  id?: string | null;
  /** The look picked for it (the web's picker): with a `shape`, the bot is drawn as picked (the Doug stays the Doug). */
  look?: {
    shape?: string;
    figure?: string;
    material?: string;
    color?: string;
    eyes?: string;
    accessory?: string;
  } | null;
}

const oneOf = <T extends string>(list: readonly T[], v: string | undefined): T | undefined =>
  v && (list as readonly string[]).includes(v) ? (v as T) : undefined;

/** Resolves an agent to its shared TALOS options using `@talos/ui/brand/talos-time`. */
export function botDoAgente(a: AgenteParaBot): TALOSOpcoes {
  const figure = oneOf<AgentFigure>(AGENT_FIGURES, a.look?.figure);
  const material = oneOf<AgentMaterial>(AGENT_MATERIALS, a.look?.material);
  // A form or a figure draws the bot as picked; a material alone keeps the bot the agent is, in that material.
  const look: AgentAppearance | null =
    (a.look?.shape && FORMAS.includes(a.look.shape)) || figure
      ? {
          shape: (a.look?.shape && FORMAS.includes(a.look.shape) ? a.look.shape : "squircle") as AgentShape,
          ...(figure ? { figure } : {}),
          ...(material ? { material } : {}),
          ...(a.look?.color ? { color: a.look.color as AgentColor } : {}),
          ...(a.look?.eyes ? { eyes: a.look.eyes as AgentEyes } : {}),
          ...(a.look?.accessory ? { accessory: a.look.accessory as AgentAccessory } : {}),
        }
      : material
        ? { material }
        : null;
  return botDoAgenteUi({
    name: a.name || a.id || "bot",
    handle: a.handle,
    role: a.role,
    builtin: a.builtin,
    look,
  });
}

/** The app's legacy agent modes → the avatar kit's states. */
export type ModoDoAgente = "idle" | "run" | "think" | "rest" | "sleep";

export function estadoDoModo(modo: ModoDoAgente, expressao?: string): EstadoDoKit {
  if (expressao === "happy" || expressao === "star" || expressao === "heart") return "terminou";
  if (expressao === "surprised") return "pedindo";
  // Eyes shut while a password is typed (the sign-in screens): focused eyes, as working.
  if (expressao === "closed") return "trabalhando";
  if (modo === "run") return "trabalhando";
  if (modo === "think") return "pensando";
  if (modo === "sleep") return "dormindo";
  return "ok";
}

/**
 * Renders the avatar kit 0.3 figure as a crisp static SVG (used for live activities, push icons, stickers, and
 * off-budget still faces). Removes fixed width/height/title so native views size and label it.
 */
export function svgDoBot(opcoes: TALOSOpcoes & { tamanho: number; estado?: EstadoDoKit; claro?: boolean }): string {
  const spec = kitFaceSpec(opcoes);
  return kitSvg(spec, {
    estado: opcoes.estado ?? "ok",
    size: opcoes.tamanho,
    claro: opcoes.claro ?? false,
    id: opcoes.id ?? "b",
  });
}

/** The icon family's colors (`ICON_COLORS` of doug-icons.js) an agent's face may take. */
export type IconColor = "green" | "yellow" | "orange" | "pink" | "violet" | "blue" | "cyan" | "white";

/**
 * An agent's color (`#rrggbb`) as the nearest of the icon family's (`iconSvg`): by its hue, white when it has almost
 * none. Pure, so it is unit-tested.
 */
export function iconColorOf(hex: string): IconColor {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex.trim());
  if (!m) return "white";
  const [r, g, b] = [m[1], m[2], m[3]].map((x) => Number.parseInt(x ?? "0", 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 0.12) return "white";
  const d = max - min;
  const h = max === r ? (((g - b) / d) % 6) * 60 : max === g ? ((b - r) / d + 2) * 60 : ((r - g) / d + 4) * 60;
  const hue = (h + 360) % 360;
  if (hue < 15 || hue >= 300) return "pink";
  if (hue < 40) return "orange";
  if (hue < 72) return "yellow";
  if (hue < 155) return "green";
  if (hue < 200) return "cyan";
  if (hue < 250) return "blue";
  return "violet";
}
