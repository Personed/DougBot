import type { Agent, ApiClient, LiveActivityState } from "@talos/client";
import { keys } from "@talos/client";
import type { QueryClient } from "@tanstack/react-query";
import { AppState } from "react-native";
import { appPushTarget } from "@/lib/push";
import { leaveFaces, liveAgentOf } from "./face";
import {
  LIVE_AWAY_GRACE_MS,
  LIVE_AWAY_POLL_MS,
  LIVE_MIN_GAP_MS,
  LIVE_POLL_MS,
  LIVE_PRESENCE_MS,
  LIVE_RESEND_MS,
  liveStaleAt,
  nativeState,
  readPresses,
} from "./logic";
import { liveActivities } from "./native";

/**
 * The person's Live Activities while the app runs (docs/adr/doug-0021-lock-screen.md, addendum 2026-12-04): the app
 * updates each one itself from the server's summary (`GET …/live-activities/state`) on every change its socket tells,
 * every few seconds while it is open, and for the half minute iOS lends it once it goes to the background. Where the
 * server pushes too (its own APNs key), each activity's token goes to it and it is told whether the app shows the
 * activity itself; a press of an activity's button answers the agent's question. One for the whole app.
 */

interface Followed {
  orgId: string;
  since: number;
  token: string | null;
  /** The server pushes this activity's updates while the app is closed. */
  pushes: boolean;
  /** What it shows now (the server's words), to send no update that changes nothing. */
  shown: string;
  /** When it was last read, and last updated (an unchanged state goes again now and then: its stale date moves on). */
  readAt: number;
  sentAt: number;
  ended: boolean;
}

export interface LiveDeps {
  api: () => ApiClient;
  locale: () => string;
  queryClient: () => QueryClient | null;
}

const followed = new Map<string, Followed>();
let deps: LiveDeps | null = null;
let foreground = AppState.currentState === "active";
const reading = new Set<string>();
/** A read the socket's changes asked for, soon (a burst of them is one read). */
let soon: ReturnType<typeof setTimeout> | null = null;

/** An agent of a workspace the app has listed, as the kit draws it; null when the app hasn't read the list. */
function agentOf(orgId: string, agentId: string) {
  const list = deps?.queryClient()?.getQueryData<Agent[]>(keys.agents(orgId));
  const agent = list?.find((a) => a.id === agentId);
  return agent ? liveAgentOf(agent) : null;
}

/** The faces an update shows, left for the widget before it shows them (the ones the app can draw). */
async function facesFor(orgId: string, state: LiveActivityState) {
  for (const id of new Set([state.agentId, ...state.faces])) await leaveFaces(id, agentOf(orgId, id));
}

/** Reads an activity's state from the server and shows it: an update, its end, or gone when nothing is left. */
async function read(id: string, force = false): Promise<void> {
  const f = followed.get(id);
  if (!f || f.ended || !deps || reading.has(id)) return;
  const now = Date.now();
  if (!force && now - f.readAt < LIVE_MIN_GAP_MS) return;
  reading.add(id);
  f.readAt = now;
  try {
    const answer = await deps.api().push.liveActivityState(f.orgId, f.since, deps.locale());
    f.pushes = answer.pushes;
    if (!answer.state) {
      f.ended = true;
      await liveActivities.end(id, null, 0);
      return;
    }
    const state = nativeState(answer.state);
    await facesFor(f.orgId, state);
    if (answer.ended) {
      f.ended = true;
      await liveActivities.end(id, state, answer.dismissInMs > 0 ? Date.now() + answer.dismissInMs : 0);
      return;
    }
    const key = JSON.stringify(state);
    if (key === f.shown && !force && Date.now() - f.sentAt < LIVE_RESEND_MS) return;
    f.shown = key;
    f.sentAt = Date.now();
    await liveActivities.update(id, state, liveStaleAt(Date.now(), f.pushes));
  } catch {
    // Offline, or another server's workspace: the activity keeps what it shows until its stale date.
  } finally {
    reading.delete(id);
  }
}

const readAll = (force = false) => {
  for (const id of followed.keys()) void read(id, force);
};

/** Follows the activities on the phone now (some may come from before the app last closed). */
function adopt() {
  for (const row of liveActivities.list()) {
    if (row.state !== "active" && row.state !== "stale") continue;
    if (!followed.has(row.id))
      followed.set(row.id, {
        orgId: row.orgId,
        since: row.since,
        token: null,
        pushes: false,
        shown: "",
        readAt: 0,
        sentAt: 0,
        ended: false,
      });
  }
}

/**
 * Starts the activity of a message the person just sent to an agent, or updates the workspace's one already on the
 * lock screen. Best effort: nothing here ever fails a send.
 */
export async function startLiveActivity(input: {
  api: ApiClient;
  orgId: string;
  orgName: string;
  brand: string;
  messageId: string;
  locale: string;
}): Promise<void> {
  if (!liveActivities.available()) return;
  try {
    const { available, start } = await input.api.push.liveActivityStart(input.orgId, input.messageId, input.locale);
    if (!start) return;
    const state = nativeState(start.state);
    await facesFor(input.orgId, state);
    adopt();
    const same = [...followed.entries()].find(([, f]) => f.orgId === input.orgId && !f.ended);
    if (same) {
      void read(same[0], true);
      return;
    }
    const id = await liveActivities.start({
      orgId: input.orgId,
      orgName: input.orgName,
      brand: input.brand,
      since: start.since,
      state,
      staleAt: liveStaleAt(Date.now(), available),
    });
    if (!id) return;
    followed.set(id, {
      orgId: input.orgId,
      since: start.since,
      token: null,
      pushes: available,
      shown: JSON.stringify(state),
      readAt: Date.now(),
      sentAt: Date.now(),
      ended: false,
    });
  } catch {
    // No activity: the conversation still shows the work.
  }
}

/** Answers the agents' questions pressed on the lock screen, then shows what changed. */
async function answerPresses() {
  if (!deps) return;
  for (const press of readPresses(liveActivities.takePresses())) {
    let ok = false;
    try {
      await deps.api().questions.answer(press.orgId, press.questionId, { choice: press.answer });
      ok = true;
    } catch {
      // Answered already, or offline: the conversation still has the question.
    }
    liveActivities.pressDone(press.id, ok);
    for (const [id, f] of followed) if (f.orgId === press.orgId) void read(id, true);
  }
}

/** Tells the server, where it pushes, whether the app shows the activities itself now. */
function presence(present: boolean) {
  if (!deps) return;
  for (const f of followed.values()) {
    if (!f.token || f.ended || !f.pushes) continue;
    void deps
      .api()
      .push.liveActivityPresence(f.token, present)
      .catch(() => {});
  }
}

/**
 * Starts following (once, while the app has a session): the activities already there, their tokens and ends, the
 * socket's changes, the app going to the background and back, and the buttons pressed. Returns the stop.
 */
export function followLiveActivities(input: LiveDeps): () => void {
  if (!liveActivities.available() && liveActivities.list().length === 0) return () => {};
  deps = input;
  adopt();
  readAll(true);
  void answerPresses();
  let away: ReturnType<typeof setInterval> | null = null;
  let awayEnds: ReturnType<typeof setTimeout> | null = null;
  const stopAway = () => {
    if (away) clearInterval(away);
    if (awayEnds) clearTimeout(awayEnds);
    away = null;
    awayEnds = null;
    liveActivities.releaseBackground();
  };
  const poll = setInterval(() => {
    if (foreground) readAll();
  }, LIVE_POLL_MS);
  const heartbeat = setInterval(() => {
    if (foreground) presence(true);
  }, LIVE_PRESENCE_MS);
  const appState = AppState.addEventListener("change", (s) => {
    const now = s === "active";
    if (now === foreground) return;
    foreground = now;
    if (now) {
      stopAway();
      adopt();
      readAll(true);
      presence(true);
      void answerPresses();
      return;
    }
    // Just closed: what iOS lends the app keeps the activity up to date, then the server (or its stale date) takes over.
    presence(false);
    if ([...followed.values()].every((f) => f.ended)) return;
    liveActivities.holdBackground();
    away = setInterval(() => readAll(), LIVE_AWAY_POLL_MS);
    awayEnds = setTimeout(stopAway, LIVE_AWAY_GRACE_MS);
  });
  const tokens = liveActivities.onPushToken((e) => {
    const f = followed.get(e.id) ?? {
      orgId: e.orgId,
      since: e.since,
      pushes: true,
      shown: "",
      readAt: 0,
      sentAt: 0,
      ended: false,
    };
    followed.set(e.id, { ...f, token: e.token });
    void (async () => {
      const target = await appPushTarget();
      await input
        .api()
        .push.registerLiveActivity(e.orgId, {
          token: e.token,
          since: e.since,
          locale: input.locale(),
          ...(target.appId ? { appId: target.appId } : {}),
          ...(target.sandbox ? { sandbox: true } : {}),
        })
        .then(() => {
          if (!foreground) presence(false);
        })
        // 409 `live_activities_off`: this server pushes none, the app keeps it up to date itself.
        .catch(() => {});
    })();
  });
  const ends = liveActivities.onEnd((e) => {
    const f = followed.get(e.id);
    if (f) f.ended = true;
    followed.delete(e.id);
    const token = e.token || f?.token;
    if (token)
      void input
        .api()
        .push.endLiveActivity(token)
        .catch(() => {});
  });
  const presses = liveActivities.onPress(() => void answerPresses());
  return () => {
    stopAway();
    clearInterval(poll);
    clearInterval(heartbeat);
    if (soon) clearTimeout(soon);
    soon = null;
    appState.remove();
    tokens?.remove();
    ends?.remove();
    presses?.remove();
    deps = null;
  };
}

/** Something changed on the socket (an agent's status, a question, an approval): read again, a burst as one read. */
export function liveActivitiesChanged() {
  if (followed.size === 0 || soon) return;
  soon = setTimeout(() => {
    soon = null;
    readAll();
  }, 800);
}
