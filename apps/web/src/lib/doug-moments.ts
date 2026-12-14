import { type AgentColor, agentGradient } from "@talos/ui/boot";
import { resetArrivalTyping } from "./arrival-typing";

/**
 * The Doug's moments over the whole app (docs/adr/doug-0060-animations.md, addendum 2026-11-30): a workspace made
 * (`ready`: he rises into his tile, which turns into the workspace's icon) and signing out (`bye`: the opening
 * backwards). One at a time; `DougMoments` draws it and ends it when it has played.
 */
export type DougMoment =
  | { kind: "ready"; name: string; logo: string | null; at: number }
  | { kind: "bye"; at: number }
  | { kind: "theme"; toDark: boolean; at: number }
  | { kind: "agent"; name: string; color: string; at: number };

let current: DougMoment | null = null;
const listeners = new Set<() => void>();
const tell = () => {
  for (const l of listeners) l();
};

export const dougMomentNow = () => current;
export function subscribeDougMoment(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** A workspace was made: `name` and its logo's address, when it has one. */
export function showWorkspaceReady(name: string, logo: string | null) {
  resetArrivalTyping();
  current = { kind: "ready", name, logo, at: Date.now() };
  tell();
}

/** The person turned the theme to dark or light: his tile turns with it, floating over the page. */
export function showThemeTurn(toDark: boolean) {
  current = { kind: "theme", toDark, at: Date.now() };
  tell();
}

/** An agent was made: he carries its avatar (in its color, `appearance.color`) in and sets it in its place. */
export function showAgentMade(name: string, color: string | null | undefined) {
  const [, deep] = agentGradient((color ?? "sky") as AgentColor);
  current = { kind: "agent", name, color: deep ?? agentGradient("sky")[1], at: Date.now() };
  tell();
}

/** The person signs out. */
export function showBye() {
  current = { kind: "bye", at: Date.now() };
  tell();
}

export function endDougMoment() {
  current = null;
  tell();
}

/** The workspace's initial for a tile without a logo: its first letter, upper case ("?" for a name without one). */
export const initialOf = (name: string) => (name.trim().match(/\p{L}|\p{N}/u)?.[0] ?? "?").toLocaleUpperCase();
