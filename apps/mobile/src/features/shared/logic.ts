/**
 * Pure helpers shared by the app's screens: agent looks, names, grammar,
 * times and the fuse of a request. No React Native, no i18n (screens turn
 * the keys into words).
 */

import { isFeminineName } from "@talos/client/lib/grammar";
import { plainLine } from "@talos/client/lib/markdown";
import { AGENT_FIGURES, AGENT_MATERIALS, type AgentFigure, type AgentMaterial } from "@talos/tokens/look";
import { type AgentColorName, isHexColor } from "@talos/ui/agent/engine";

/** The preset colors; a custom "#rrggbb" ("Personalizar") is a color too. */
export const AGENT_COLORS = ["sky", "indigo", "violet", "rose", "amber", "green", "teal", "graphite"] as const;
export type AgentColor = AgentColorName;
export const AGENT_EYES = ["round", "dots", "wide", "happy", "sleepy"] as const;
export type AgentEyes = (typeof AGENT_EYES)[number];
export const AGENT_ACCESSORIES = [
  "none",
  "hat",
  "cap",
  "headphones",
  "bow",
  "crown",
  "antenna",
  "headset",
  "beanie",
  "party",
  "flower",
  "scarf",
] as const;
/** What only the TALOS draws (the web's `AGENT_BOT_ACCESSORIES`): allowed beside the pixel ones. */
export const AGENT_BOT_ACCESSORIES = ["tie", "keys"] as const;
export type AgentAccessory = (typeof AGENT_ACCESSORIES)[number] | (typeof AGENT_BOT_ACCESSORIES)[number];
export const ALL_ACCESSORIES: readonly AgentAccessory[] = [...AGENT_ACCESSORIES, ...AGENT_BOT_ACCESSORIES];
/** The TALOS's forms (the web's `AGENT_SHAPES`): a look with one draws as picked. */
export const AGENT_SHAPES = ["squircle", "quadrado", "petala", "monitor", "torre", "moeda", "hexagono"] as const;
export type AgentShape = (typeof AGENT_SHAPES)[number];
/** The kit's free figures and the body's materials: one list for every app (`@talos/tokens/look`). */
export { AGENT_FIGURES, AGENT_MATERIALS, type AgentFigure, type AgentMaterial };

export interface AgentLook {
  color: AgentColor;
  eyes: AgentEyes;
  accessory?: AgentAccessory;
  /** Who it is (its TALOS is drawn from its name, handle and role) and its real photo, when the agent is known. */
  id?: string;
  name?: string;
  handle?: string;
  role?: string;
  builtin?: string | null;
  photo?: string | null;
  /** The photo animated in each state (doug-0167): only beside a photo. */
  photoMoods?: Partial<Record<"idle" | "working" | "waiting" | "sleeping", string>>;
  shape?: AgentShape;
  /** A free figure of the kit, drawn instead of `shape`. */
  figure?: AgentFigure;
  /** The body's material (glass, plush or flat). */
  material?: AgentMaterial;
}

const pick = <T extends string>(list: readonly T[], v: unknown): T | undefined =>
  typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : undefined;

/** A stored color the engine can draw: a preset or a custom "#rrggbb" (lowercased), else undefined. */
export const colorOf = (v: unknown): AgentColor | undefined =>
  pick(AGENT_COLORS, v) ?? (isHexColor(v) ? (v.toLowerCase() as AgentColor) : undefined);

/** The look the engine draws: only known values (the backend's allow-list), else the default agent. */
export function agentLook(
  agent:
    | {
        appearance?: unknown;
        id?: string;
        name?: string;
        handle?: string;
        role?: string | null;
        builtin?: string | null;
        photo?: string | null;
        photoMoods?: Partial<Record<"idle" | "working" | "waiting" | "sleeping", string>> | null;
      }
    | null
    | undefined,
): AgentLook {
  const raw = agent?.appearance;
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const accessory = pick(ALL_ACCESSORIES, o.accessory);
  const shape = pick(AGENT_SHAPES, o.shape);
  const figure = pick(AGENT_FIGURES, o.figure);
  const material = pick(AGENT_MATERIALS, o.material);
  const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  const id = text(agent?.id);
  const name = text(agent?.name);
  const handle = text(agent?.handle);
  const role = text(agent?.role);
  const builtin = text(agent?.builtin);
  const photo = text(agent?.photo);
  const moods = photo && agent?.photoMoods && typeof agent.photoMoods === "object" ? agent.photoMoods : null;
  return {
    color: colorOf(o.color) ?? "sky",
    eyes: pick(AGENT_EYES, o.eyes) ?? "round",
    ...(accessory && accessory !== "none" ? { accessory } : {}),
    ...(id ? { id } : {}),
    ...(name ? { name } : {}),
    ...(handle ? { handle } : {}),
    ...(role ? { role } : {}),
    ...(builtin ? { builtin } : {}),
    ...(photo ? { photo } : {}),
    ...(moods ? { photoMoods: moods } : {}),
    ...(shape ? { shape } : {}),
    ...(figure ? { figure } : {}),
    ...(material ? { material } : {}),
  };
}

/** Which grammar keys to use with a name (`mobile.grammar.*F` / `*M`), by the web's rule. */
export const genderOf = (name: string): "F" | "M" => (isFeminineName(name) ? "F" : "M");

/** The letter on a person's avatar. */
export function initialOf(name: string) {
  const first = name.trim().charAt(0);
  return first ? first.toUpperCase() : "?";
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

/** Whole days between the day of `iso` and today (0 = today), in local time. */
export function daysAgo(iso: string, now = new Date()) {
  return Math.round((startOfDay(now) - startOfDay(new Date(iso))) / 86_400_000);
}

/** How a time is said in a list: the clock today, "Ontem", the weekday this week, else the date. */
export type WhenKind = "time" | "yesterday" | "weekday" | "date";
export function whenKind(iso: string, now = new Date()): WhenKind {
  const days = daysAgo(iso, now);
  if (days <= 0) return "time";
  if (days === 1) return "yesterday";
  if (days < 7) return "weekday";
  return "date";
}

/** The time `useNow` keeps, and how often its interval reads it. */
export interface PacedClock {
  every: number;
  now: number;
}

/**
 * `useNow`'s clock once asked to move every `every` ms, at `at`. The same pace keeps the time its interval last read, so
 * every draw in between reads the same and a count steps evenly; a new pace reads it afresh, as the time kept can be a
 * whole interval of the old pace old (a minute's, just as a count of seconds starts).
 */
export const pacedClock = (clock: PacedClock, every: number, at: number): PacedClock =>
  clock.every === every ? clock : { every, now: at };

/** "Bom dia", "Boa tarde", "Boa noite" by the hour. */
export function greetingKey(now = new Date()): "morning" | "afternoon" | "evening" {
  const h = now.getHours();
  if (h >= 5 && h < 12) return "morning";
  if (h >= 12 && h < 18) return "afternoon";
  return "evening";
}

export { firstName } from "@talos/client/lib/format";

/** Ids that are safe to put in a route. */
export const isSafeId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,80}$/.test(id);

/** One line of text for previews: no Markdown marks, spaces collapsed. */
export const previewOf = plainLine;

/** Words kept as written inside a name when it is shouted ("JOÃO (SEO)" → "João (SEO)"). */
const KEPT = /^\(.*\)$/;

/**
 * An agent's name as people write it, wherever it is shown: one typed in capitals ("ROSA", "JUNIN") reads "Rosa",
 * "Junin"; one typed all in lower case ("junin") gets its capital ("Junin"); a name already in mixed case, a short
 * acronym ("QA", "IA") and what is in parentheses stay as they are. Display only: what is stored never changes.
 */
export function displayCase(name: string): string {
  const letters = name.replace(/[^\p{L}]/gu, "");
  if (letters.length <= 2) return name;
  if (letters === letters.toLocaleLowerCase()) return name.charAt(0).toLocaleUpperCase() + name.slice(1);
  if (letters !== letters.toLocaleUpperCase()) return name;
  let inParens = false;
  return name
    .split(/(\s+)/)
    .map((w) => {
      if (w.startsWith("(")) inParens = true;
      const keep = inParens || KEPT.test(w);
      if (w.endsWith(")")) inParens = false;
      if (keep || !/\p{L}/u.test(w)) return w;
      const lower = w.toLocaleLowerCase();
      return lower.charAt(0).toLocaleUpperCase() + lower.slice(1);
    })
    .join("");
}
