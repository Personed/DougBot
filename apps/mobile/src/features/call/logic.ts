import type { Agent, LiveVoiceRoom, OrgSummary } from "@talos/client";
import { mayAsk } from "@talos/client/lib/audience";
import type { Who } from "@talos/client/lib/live-host";
import { isRightHand } from "@talos/client/lib/right-hand";

/** Pure rules of a call on the phone (docs/adr/doug-0006-live-voice.md, the phone app), kept apart to be tested. */

/** A sound past this (0 to 1, WebRTC's `audioLevel`) is someone talking. */
export const TALKING_LEVEL = 0.06;

/**
 * How loud each one is, from WebRTC's stats: the remote tracks (`inbound-rtp`, by their track) and this phone's
 * microphone (`media-source`). Levels come squared up a little so a voice lights its tile like the web's glow.
 */
export function levelsFromStats(
  reports: Iterable<Record<string, unknown>>,
  whoOfTrack: (trackId: string) => Who | null,
  me: Who,
): Map<Who, number> {
  const out = new Map<Who, number>();
  const put = (who: Who, level: number) =>
    out.set(who, Math.max(out.get(who) ?? 0, Math.min(1, Math.sqrt(level) * 1.4)));
  for (const r of reports) {
    const level = typeof r.audioLevel === "number" ? r.audioLevel : null;
    if (level === null || r.kind !== "audio") continue;
    if (r.type === "media-source") put(me, level);
    else if (r.type === "inbound-rtp") {
      const track = typeof r.trackIdentifier === "string" ? r.trackIdentifier : "";
      const who = whoOfTrack(track);
      if (who) put(who, level);
    }
  }
  return out;
}

/**
 * This phone runs the agents' voices while other people are on the call: they can't hear the agents (a phone can't
 * pass the agents' audio on), so the call says that someone on a computer fixes it.
 */
export function phoneHostsOthers(room: LiveVoiceRoom | null, me: string): boolean {
  if (!room || room.hostUserId !== me || room.agentIds.length === 0) return false;
  return room.people.some((p) => p.userId !== me);
}

/** "3:07", "1:02:45": how long the call has been on. */
export function elapsedText(since: number, now: number): string {
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** The people and agents on the call, as tiles: the people first (this phone's person leading), then the agents. */
export function tilesOf(room: LiveVoiceRoom | null, me: string): Who[] {
  if (!room) return [`person:${me}`];
  const people = room.people.map((p) => p.userId);
  const ordered = [me, ...people.filter((id) => id !== me)];
  return [...ordered.map((id): Who => `person:${id}`), ...room.agentIds.map((id): Who => `agent:${id}`)];
}

/** What the conversation's call button does when pressed (`CallButton`). */
export type CallPress = "open" | "join" | "call-agent" | "start" | "needs-key";

/**
 * The call button's press, from what is known: the call this phone is on, a call live here, an agent's DM, and
 * whether the workspace's voice key works (`null` while asked). The button never hides: an agent's DM with no voice
 * key says what is missing (`needs-key`); while the key is still being asked it calls as if it works (the call itself
 * says so). A group opens "Chamada de voz", where people can call with no key.
 */
export function callPress({
  inThisCall,
  live,
  dmAgent,
  keyOk,
}: {
  inThisCall: boolean;
  live: boolean;
  dmAgent: boolean;
  keyOk: boolean | null;
}): CallPress {
  if (inThisCall) return "open";
  if (live) return "join";
  if (dmAgent) return keyOk === false ? "needs-key" : "call-agent";
  return "start";
}

// ── The minimized call's bar (docs/adr/doug-0057-redesign-vidro-celular.md) ──

/** The bar's height and the room under it before the app starts. */
export const CALL_BAR_H = 44;
const CALL_BAR_GAP = 8;

/**
 * Whether the bar shows: a call on and not over, and the person not on the call's own screen (`/call`, where the bar
 * would sit under it on Android and say nothing new anywhere) nor, with an agent, in the conversation it is had in
 * (`inChat`: its own bar is over the composer there, `CallVoiceBar`).
 */
export const callBarShown = (on: boolean, phase: string | null, pathname: string, inChat: string | null = null) =>
  on && phase !== "ended" && pathname !== "/call" && (inChat === null || pathname !== `/chat/${inChat}`);

/** One turn of what was said on a call with an agent. */
export interface CallLine {
  n: number;
  who: "agent" | "me";
  text: string;
}

/** Turns kept, and the words of one. */
const LINES_MAX = 6;
const LINE_MAX = 600;

/** The turns with more words: the same speaker goes on in theirs, another starts a new one. */
export function withLine(lines: readonly CallLine[], who: CallLine["who"], delta: string): CallLine[] {
  const last = lines.at(-1);
  if (last?.who === who) {
    const text = `${last.text}${delta}`;
    return [...lines.slice(0, -1), { ...last, text: text.length > LINE_MAX ? `…${text.slice(-LINE_MAX)}` : text }];
  }
  const text = delta.trimStart();
  return text ? [...lines, { n: (last?.n ?? 0) + 1, who, text }].slice(-LINES_MAX) : [...lines];
}

/**
 * The strip the bar takes at the top while it shows: the status bar's room, the bar and a gap. The app is laid out
 * under it, so the bar never covers a screen's own buttons; zero with no bar.
 */
export const callBarRoom = (shown: boolean, statusTop: number) =>
  shown ? statusTop + 4 + CALL_BAR_H + CALL_BAR_GAP : 0;

/**
 * Agents the caller may invite into an ongoing call (`canTalkTo` / audience rules + `talk_to_agents`), excluding
 * unlisted private agents and those already in the call, with the team's right hand (the Doug) first.
 */
export function inviteableCallAgents(
  agents: readonly Agent[],
  org: Pick<OrgSummary, "permissions"> | null | undefined,
  inCallIds: readonly string[],
): Agent[] {
  const inCall = new Set(inCallIds);
  return agents
    .filter((a) => a.listed !== false && mayAsk(org as OrgSummary, a) && !inCall.has(a.id))
    .sort((a, b) => Number(isRightHand(b)) - Number(isRightHand(a)));
}

/** The call's voice level for the bar's live dot (0..1): the agent's, or the loudest one in a room. */
export function callLevel(state: { level?: number; levels?: Partial<Record<string, number>> }): number {
  if (typeof state.level === "number") return Math.max(0, Math.min(1, state.level));
  const all = Object.values(state.levels ?? {}).filter((v): v is number => typeof v === "number");
  return all.length ? Math.max(0, Math.min(1, Math.max(...all))) : 0;
}

/** `car`: the system's own route, the car's (docs/adr/doug-0130-carplay-voice.md): nothing forced, no proximity sensor. */
export type CallRoute = "earpiece" | "speaker" | "car";

export interface CallAudioDriver {
  start(setup?: { auto?: boolean; media?: "video" | "audio"; ringback?: string }): void;
  stop(setup?: { busytone?: string }): void;
  setKeepScreenOn(enable: boolean): void;
  /** `true` forces loudspeaker (flag 1); `null` restores default route — Bluetooth/headset when connected, else earpiece (flag 0). */
  setForceSpeakerphoneOn(flag: boolean | null): void;
  startProximitySensor(): void;
  stopProximitySensor(): void;
}

const safe = (fn: () => void) => {
  try {
    fn();
  } catch {}
};

/** Pure controller around `InCallManager`, kept in `logic.ts` so Bun tests run without loading React Native. */
export function createCallAudio(driver: CallAudioDriver) {
  let on = false;

  function setRoute(route: CallRoute) {
    if (!on) return;
    safe(() => driver.setForceSpeakerphoneOn(route === "speaker" ? true : null));
    // At the ear the screen goes dark (no cheek taps); on the loudspeaker the phone is in the hand or on the table.
    if (route !== "earpiece") safe(() => driver.stopProximitySensor());
    else safe(() => driver.startProximitySensor());
  }

  function start(route: CallRoute) {
    if (!on) {
      on = true;
      safe(() => driver.start({ media: "audio" }));
      // In the car the phone's own screen is left alone (it is often locked in a pocket).
      safe(() => driver.setKeepScreenOn(route !== "car"));
    }
    setRoute(route);
  }

  function stop() {
    if (!on) return;
    on = false;
    safe(() => driver.stopProximitySensor());
    safe(() => driver.setKeepScreenOn(false));
    safe(() => driver.stop());
  }

  return { start, setRoute, stop, isOn: () => on };
}
