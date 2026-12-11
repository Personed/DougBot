import type { LiveActivityState } from "@talos/client";

/**
 * Live Activities (docs/adr/doug-0021-lock-screen.md, addendum 2026-12-04), the pure part: when a sent message starts
 * one, the faces the app leaves for the widget, how often the app updates it itself, and what a press on its buttons
 * says. The server decides what it shows (`GET …/live-activities/state`): the app never words it.
 */

/** A message sent to an agent starts one when an agent will work on it: not one steered into work already going
 * (it has its own), nor a GIF or a sticker alone (no agent answers it). */
export function startsLiveActivity(input: {
  os: string;
  toAgent: boolean;
  steered: boolean;
  mediaAlone: boolean;
}): boolean {
  return input.os === "ios" && input.toAgent && !input.steered && !input.mediaAlone;
}

/** The agent's color as the widget reads it: `#rrggbb`, else the identity's green. */
export function liveColor(color: string | null | undefined): string {
  return color && /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : "#d97706";
}

/**
 * The face's look by where the work is: at work (and in line) its working eyes, asking when it waits on the person,
 * pleased once done, still otherwise. The avatar kit's own states (`EstadoDoKit`), never drawn anew.
 */
export const FACE_LOOKS = ["trabalhando", "pedindo", "terminou", "ok"] as const;
export type FaceLook = (typeof FACE_LOOKS)[number];

export function faceLookOf(phase: LiveActivityState["phase"]): FaceLook {
  if (phase === "work" || phase === "queued") return "trabalhando";
  if (phase === "wait") return "pedindo";
  if (phase === "done") return "terminou";
  return "ok";
}

/**
 * The file a face is left in, in the app group's `live` folder: one per agent, look and lock screen theme. The widget
 * reads the same name (`FaceStore.file` in targets/live-activity/DougLook.swift).
 */
export function faceFile(agentId: string, look: FaceLook, dark: boolean): string | null {
  return /^[a-z0-9-]{1,64}$/i.test(agentId) ? `${agentId.toLowerCase()}-${look}-${dark ? "dark" : "light"}.png` : null;
}

/** While the app is open it reads the state this often, besides every change its socket tells. */
export const LIVE_POLL_MS = 10_000;
/** Just closed, iOS lends the app this long: it keeps the activity up to date meanwhile, this often. */
export const LIVE_AWAY_GRACE_MS = 25_000;
export const LIVE_AWAY_POLL_MS = 3_000;
/** Never two reads of one activity closer than this (a burst of changes is one read). */
export const LIVE_MIN_GAP_MS = 1_000;
/** An unchanged state goes again this often while the app reads it, so its stale date never passes meanwhile. */
export const LIVE_RESEND_MS = 60_000;
/** The app says again it shows the activity itself this often, under the server's two minutes. */
export const LIVE_PRESENCE_MS = 60_000;

/**
 * When an update the app makes goes out of date (the widget then says to open the app): with the server pushing
 * while the app is closed, its 15 minutes; else 5 minutes after the app last could look, as nothing else will.
 */
export function liveStaleAt(now: number, pushes: boolean): number {
  return now + (pushes ? 15 : 5) * 60_000;
}

/** A press of one of the activity's buttons (`DougAnswerIntent`), as the module hands it over: checked. */
export interface LivePress {
  id: string;
  orgId: string;
  questionId: string;
  answer: string;
}

const ID = /^[0-9a-f-]{8,64}$/i;

export function readPresses(raw: unknown): LivePress[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list.flatMap((p): LivePress[] => {
    const e = (p ?? {}) as Record<string, unknown>;
    const { id, orgId, questionId, answer } = e;
    if (typeof id !== "string" || id.length === 0 || id.length > 64) return [];
    if (typeof orgId !== "string" || !ID.test(orgId) || typeof questionId !== "string" || !ID.test(questionId))
      return [];
    if (typeof answer !== "string" || !answer.trim() || answer.length > 200) return [];
    return [{ id, orgId, questionId, answer }];
  });
}

/** What the module takes as a state: every field, as the widget's `ContentState` decodes it. */
export function nativeState(state: LiveActivityState): LiveActivityState {
  return {
    phase: state.phase,
    agentId: state.agentId,
    agentName: state.agentName,
    role: state.role,
    color: liveColor(state.color),
    line: state.line,
    detail: state.detail,
    stepsDone: Math.max(0, Math.round(state.stepsDone)),
    steps: Math.max(0, Math.round(state.steps)),
    stepLine: state.stepLine,
    since: state.since,
    open: Math.max(0, Math.round(state.open)),
    faces: state.faces.slice(0, 3),
    answers: state.answers.slice(0, 3),
    questionId: state.questionId,
    channelId: state.channelId,
    threadId: state.threadId,
    stale: state.stale,
  };
}
