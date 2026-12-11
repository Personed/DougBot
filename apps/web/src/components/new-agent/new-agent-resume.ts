import type { AgentFullLook } from "@talos/ui";
import type { CardLevel, PersonalStarter, RoleId } from "@/lib/new-agent";

export type Look = AgentFullLook;
export type LookPatch = Partial<Look>;
export type TeamRole = Exclude<RoleId, "custom">;
/** A starting point: from scratch, a personal starter or a team's ready-made role. */
export type Pick = "zero" | PersonalStarter["id"] | TeamRole;

export interface Draft {
  name: string;
  /** What it does, in its own voice: its bubble on the card, its first message, its setup's `hello`. */
  what: string;
  look: Look;
  /** The connected apps it gets at once, at their levels (catalog ids). */
  apps: Record<string, CardLevel>;
  /** The skills it opens when needed (library ids); null: its starting point's suggestions, as they load. */
  skills: string[] | null;
  /** How it works: its instructions, edited on the card. */
  instructions: string;
}

export interface NewAgentRequest {
  /** A channel's "Criar agente": it starts in that channel too. */
  channelId?: string | null;
  /** Back from connecting an app elsewhere (OAuth): the card as it was, and the app that just connected. */
  resume?: { sel: Pick; drafts: Partial<Record<Pick, Draft>>; connected: string | null };
  /** A plan account of the person's own just connected ("Criar um agente com este plano"): it thinks with that one. */
  accountId?: string;
}

export interface Flight {
  agentId: string;
  look: Look;
  from: DOMRect;
}

export const RESUME_KEY = "agentes:new-agent";
export const RESUME_PARAM = "newAgent";
export const RESUME_TTL = 60 * 60 * 1000;

export interface Saved {
  org: string;
  at: number;
  channelId: string | null;
  sel: Pick;
  drafts: Partial<Record<Pick, Draft>>;
  /** The app being connected (catalog id). */
  pending: string;
}

export function saveForReturn(saved: Omit<Saved, "at">) {
  try {
    sessionStorage.setItem(RESUME_KEY, JSON.stringify({ ...saved, at: Date.now() }));
  } catch {
    // No storage (a private window): back from the provider the card starts over.
  }
}

export function forgetReturn() {
  try {
    sessionStorage.removeItem(RESUME_KEY);
  } catch {
    // Nothing kept.
  }
}

/** The card to reopen when this page is the way back from connecting one of its apps; takes its parameters out. */
export function takeResume(orgId: string): NewAgentRequest | null {
  if (typeof window === "undefined") return null;
  const url = new URL(window.location.href);
  if (url.searchParams.get(RESUME_PARAM) !== "resume") return null;
  const connected = url.searchParams.get("connected");
  for (const param of [RESUME_PARAM, "connected", "outcome"]) url.searchParams.delete(param);
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  let saved: Saved | null = null;
  try {
    saved = JSON.parse(sessionStorage.getItem(RESUME_KEY) ?? "null") as Saved | null;
  } catch {
    saved = null;
  }
  forgetReturn();
  if (!saved || saved.org !== orgId || Date.now() - saved.at > RESUME_TTL) return null;
  return {
    channelId: saved.channelId,
    resume: { sel: saved.sel, drafts: saved.drafts, connected: connected === saved.pending ? connected : null },
  };
}
