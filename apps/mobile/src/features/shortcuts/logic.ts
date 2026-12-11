import { isSafeId } from "../shared/logic";

/**
 * "Falar com o agente" from outside the app (docs/adr/doug-0126-talk-from-the-button.md): the iPhone's Action Button,
 * Siri, the lock screen, a widget, Android's tile. Pure rules, so they are tested without a phone.
 */

export type TalkMode = "voice" | "dictate";

/** What a button asked for. Left out: the person's own choice in Atalhos. */
export interface TalkAsk {
  org?: string;
  agent?: string;
  mode?: TalkMode;
  /** The account's place on this phone (`server-choice.ts`), when the button named one. */
  place?: string;
}

/** One agent a button may call: where it lives and what to call it. */
export interface TalkAgent {
  place: string;
  orgId: string;
  id: string;
  name: string;
  workspace: string;
}

/** The person's choices in Atalhos, on this phone. */
export interface TalkSettings {
  enabled: boolean;
  mode: TalkMode;
  /** The agent the buttons call; null: the right hand of the workspace that is open. */
  agent: TalkAgent | null;
}

export const DEFAULT_TALK: TalkSettings = { enabled: true, mode: "voice", agent: null };

/** How long a press waits for a sign-in or a workspace to open; past it, it is over. */
export const TALK_WAIT_MS = 10 * 60_000;
/** Agents kept for the system's pickers, newest workspaces first. */
export const TALK_AGENTS_MAX = 60;

const isMode = (v: unknown): v is TalkMode => v === "voice" || v === "dictate";
const decode = (s: string) => {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return "";
  }
};

/**
 * `talos://talk?org=&agent=&mode=voice|dictate&k=` as the system hands it (also `agenteschat://talk` and `/talk`), or
 * null for any other address. `k` is the proof that a button of this phone made the link. Anything malformed is left
 * out, never guessed.
 */
export function talkFromUrl(url: string): { ask: TalkAsk; proof: string | null } | null {
  const match = /^(?:(?:talos|agenteschat):\/\/\/?|\/)talk\/?(?:\?([^#]*))?(?:#.*)?$/i.exec(url.trim());
  if (!match) return null;
  const q: Record<string, string> = {};
  for (const pair of (match[1] ?? "").split("&")) {
    const at = pair.indexOf("=");
    if (at > 0) q[decode(pair.slice(0, at))] = decode(pair.slice(at + 1));
  }
  const ask: TalkAsk = {};
  if (isSafeId(q.org)) ask.org = q.org;
  if (isSafeId(q.agent)) ask.agent = q.agent;
  if (isMode(q.mode)) ask.mode = q.mode;
  return { ask, proof: q.k && /^[A-Za-z0-9_-]{16,128}$/.test(q.k) ? q.k : null };
}

/** The link a button opens. */
export function talkUrl(ask: TalkAsk): string {
  const q = [
    ask.org ? `org=${encodeURIComponent(ask.org)}` : null,
    ask.agent ? `agent=${encodeURIComponent(ask.agent)}` : null,
    ask.mode ? `mode=${ask.mode}` : null,
  ].filter(Boolean);
  return q.length ? `talos://talk?${q.join("&")}` : "talos://talk";
}

const isAgent = (v: unknown): v is TalkAgent => {
  const a = v as Partial<TalkAgent> | null;
  return Boolean(
    a &&
      typeof a === "object" &&
      typeof a.place === "string" &&
      isSafeId(a.orgId) &&
      isSafeId(a.id) &&
      typeof a.name === "string" &&
      typeof a.workspace === "string",
  );
};

/** The choices as stored; anything unreadable is the default. */
export function talkSettingsFrom(raw: string | null): TalkSettings {
  try {
    const v = JSON.parse(raw ?? "null") as Partial<TalkSettings> | null;
    if (!v || typeof v !== "object") return DEFAULT_TALK;
    return {
      enabled: v.enabled !== false,
      mode: isMode(v.mode) ? v.mode : "voice",
      agent: isAgent(v.agent) ? v.agent : null,
    };
  } catch {
    return DEFAULT_TALK;
  }
}

/** The agents as stored, of the places still signed in. */
export function talkAgentsFrom(raw: string | null, places: readonly string[]): TalkAgent[] {
  try {
    const v = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter(isAgent).filter((a) => places.includes(a.place)) : [];
  } catch {
    return [];
  }
}

/** The list with one workspace's agents as they are now (first), the others' as they were. */
export function withWorkspaceAgents(
  known: readonly TalkAgent[],
  here: { place: string; orgId: string },
  agents: readonly TalkAgent[],
): TalkAgent[] {
  const others = known.filter((a) => a.place !== here.place || a.orgId !== here.orgId);
  return [...agents, ...others].slice(0, TALK_AGENTS_MAX);
}

/**
 * The chosen agent still exists: kept, with its name as it is now. Gone from a workspace just read: null (the right
 * hand answers instead). In a workspace not read now, it stays as it was.
 */
export function keptAgent(
  chosen: TalkAgent | null,
  here: { place: string; orgId: string },
  agents: readonly TalkAgent[],
  places: readonly string[],
): TalkAgent | null {
  if (!chosen) return null;
  if (!places.includes(chosen.place)) return null;
  if (chosen.place !== here.place || chosen.orgId !== here.orgId) return chosen;
  return agents.find((a) => a.id === chosen.id) ?? null;
}

/** Where a press goes: which account, workspace, agent (null: the right hand there) and how. */
export interface TalkGoal {
  place: string;
  orgId: string;
  agentId: string | null;
  mode: TalkMode;
}

/**
 * What a press means now. A button that names an agent or a workspace wins over the choice in Atalhos; one that names
 * nothing takes it. `gone`: it names a workspace this phone isn't in.
 */
export function talkGoal(
  ask: TalkAsk,
  settings: TalkSettings,
  here: { place: string; orgId: string; orgIds: readonly string[] },
  known: readonly TalkAgent[],
  places: readonly string[],
): TalkGoal | "off" | "gone" {
  if (!settings.enabled) return "off";
  const mode = ask.mode ?? settings.mode;
  const named = ask.org || ask.agent;
  const chosen = named ? null : settings.agent;
  const orgId = ask.org ?? chosen?.orgId;
  const agentId = ask.agent ?? chosen?.id ?? null;
  // The place the button or the choice named, if this phone is still signed in there.
  const asked = ask.place ?? chosen?.place;
  if (asked && asked !== here.place)
    return places.includes(asked) && orgId ? { place: asked, orgId, agentId, mode } : "gone";
  if (!orgId) {
    // Only an agent: its workspace, as this phone knows it; unknown, it is looked for in the one that is open.
    const home = agentId ? known.find((a) => a.id === agentId) : undefined;
    if (home && (home.place !== here.place ? places.includes(home.place) : here.orgIds.includes(home.orgId)))
      return { place: home.place, orgId: home.orgId, agentId, mode };
    return { place: here.place, orgId: here.orgId, agentId, mode };
  }
  if (here.orgIds.includes(orgId)) return { place: here.place, orgId, agentId, mode };
  const elsewhere = known.find((a) => a.orgId === orgId && a.place !== here.place && places.includes(a.place));
  return elsewhere ? { place: elsewhere.place, orgId, agentId, mode } : "gone";
}

/** Why the voice can't start, each with its own way out on the screen. */
export type TalkBlock =
  | "voice-off"
  | "dictate-off"
  | "dictate-limit"
  | "agent-gone"
  | "agent-locked"
  | "mic-blocked"
  | "offline";

/** The first thing in the way, in the order a person can solve it. */
export function talkBlock(input: {
  mode: TalkMode;
  agent: "ok" | "gone" | "locked";
  voice: "ok" | "off" | null;
  dictation: boolean | null;
  mic: "granted" | "ask" | "blocked";
}): TalkBlock | null {
  if (input.agent === "gone") return "agent-gone";
  if (input.agent === "locked") return "agent-locked";
  if (input.mode === "voice" && input.voice === "off") return "voice-off";
  if (input.mode === "dictate" && input.dictation === false) return "dictate-off";
  if (input.mic === "blocked") return "mic-blocked";
  return null;
}

/**
 * What a press does (docs/adr/doug-0155-iphone-action-button-dictation.md): its mode and the first thing in the way. A
 * voice press where the call can't start (voice off in the workspace, or no call on this phone) records a message
 * instead when voice messages are on: the button is pressed to say something, and a voice message says it. Dictating
 * past this person's allowance for now is said before the conversation opens, never as a toast inside it.
 */
export function talkPlan(input: {
  mode: TalkMode;
  agent: "ok" | "gone" | "locked";
  voice: "ok" | "off" | null;
  dictation: boolean | null;
  /** `voice.allowed` for this person, when known. */
  allowed: boolean | null;
  mic: "granted" | "ask" | "blocked";
}): { mode: TalkMode; block: TalkBlock | null } {
  const mode = input.mode === "voice" && input.voice === "off" && input.dictation === true ? "dictate" : input.mode;
  const block = talkBlock({ ...input, mode });
  if (block) return { mode, block };
  if (mode === "dictate" && input.allowed === false) return { mode, block: "dictate-limit" };
  return { mode, block: null };
}

/**
 * Whether a press knows enough to start. Dictation waits for neither live voice nor a call: only the workspace's
 * voice messages and this person's allowance. A voice press also waits for live voice, which may send it to dictate.
 */
export function talkReady(input: {
  mode: TalkMode;
  here: boolean;
  agents: boolean;
  settings: boolean;
  voice: boolean;
  allowed: boolean;
}): boolean {
  if (!input.here || !input.agents || !input.settings) return false;
  return input.mode === "dictate" ? input.allowed : input.voice;
}

/** The DM with this agent already on the phone, so a press opens it with no round trip; null: ask the server. */
export function cachedDm(
  dms: readonly { channelId: string; with: { type: string; id: string } }[] | undefined,
  agentId: string,
): string | null {
  return dms?.find((d) => d.with.type === "agent" && d.with.id === agentId)?.channelId ?? null;
}

/** A take being recorded hands free, as a press finds it. */
export interface DictatingNow {
  channelId: string;
  agentId: string | null;
}

/**
 * A press while a message is being recorded (docs/adr/doug-0155-iphone-action-button-dictation.md): the same button
 * pressed again sends it (`send`), as the Action Button's second press. A press that names another agent sends this
 * one and starts there (`send-then-start`). A voice press, or one nobody vouches for, leaves the take alone.
 */
export function pressWhileDictating(
  now: DictatingNow | null,
  press: { mode: TalkMode; agentId: string | null; trusted: boolean },
): "start" | "send" | "send-then-start" {
  if (!now || !press.trusted || press.mode !== "dictate") return "start";
  if (press.agentId && now.agentId && press.agentId !== now.agentId) return "send-then-start";
  return "send";
}

/** What the phone's own buttons are told (`TalkEntry.configure`): never a key nor a message. */
export interface TalkConfig {
  enabled: boolean;
  mode: TalkMode;
  place: string | null;
  orgId: string | null;
  agentId: string | null;
  agentName: string | null;
  agents: TalkAgent[];
}

export function talkConfig(settings: TalkSettings, fallback: TalkAgent | null, agents: TalkAgent[]): TalkConfig {
  const agent = settings.agent ?? fallback;
  return {
    enabled: settings.enabled,
    mode: settings.mode,
    place: agent?.place ?? null,
    orgId: agent?.orgId ?? null,
    agentId: agent?.id ?? null,
    agentName: agent?.name ?? null,
    agents,
  };
}
