import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useApi } from "../api/context";
import { ApiError } from "../api/http";
import { keys } from "../api/keys";
import type { BrowserHandoff, DesktopPictureView, DesktopStatus } from "../api/types";
import { handoffScreen } from "../browser";
import { screenId } from "../lib/seat";
import { useSeat } from "../lib/seat-context";
import type { DesktopMode, DesktopViewState } from "./protocol";

/**
 * The agent's screen in the apps (ADR 0058): what the dialog's screen shows, the
 * viewer sockets' addresses, and what each of their close codes means.
 */

export {
  DESKTOP_CLOSE,
  type DesktopMode,
  type DesktopRetry,
  type DesktopViewState,
  desktopCloseState,
  desktopModeFrame,
  desktopRetryMs,
  desktopSocketUrl,
  PASTE_MAX_BYTES,
  pasteBytes,
} from "./protocol";

/** What `GET …/desktop`'s `reason` means for the screen. */
export function desktopReasonState(reason: string | null): "offline" | "outdated" | "unavailable" {
  if (reason === "offline" || reason === "other_server") return "offline";
  if (reason === "runner_outdated") return "outdated";
  return "unavailable";
}

/**
 * What the screen shows before any socket opens, from its state; null: open it (a screen that isn't running
 * starts on its first viewer).
 */
export function desktopStatusState(status: DesktopStatus, userId: string): DesktopViewState | null {
  if (!status.available) return desktopReasonState(status.reason);
  if (status.controllerUserId && status.controllerUserId !== userId) return "hidden";
  // A held agent's screen that runs may be watched; one that doesn't isn't started until the hold ends.
  if (status.held && !status.running) return "held";
  return null;
}

/**
 * Whether helping with `h` happens on the agent's whole screen: a request on the screen itself, or one in its browser
 * whose window is on that screen (`status.handoff` is the same one) for someone who may drive the screen. Who may only
 * drive the browser helps in its page.
 */
export function drivesOnDesktop(
  h: Pick<BrowserHandoff, "id" | "screen">,
  status: Partial<Pick<DesktopStatus, "available" | "canControl" | "handoff">> | null | undefined,
): boolean {
  if (handoffScreen(h) === "desktop") return true;
  return status?.available === true && status.canControl === true && status.handoff?.id === h.id;
}

/** Control while the handoff holding the desktop is this person's and they help there (`drivesOnDesktop`). */
export function desktopMode(
  status: Pick<DesktopStatus, "handoff" | "available" | "canControl">,
  userId: string,
): DesktopMode {
  const h = status.handoff;
  return h?.status === "active" && h.controllerUserId === userId && drivesOnDesktop(h, status) ? "control" : "watch";
}

/** Why this person drives only the agent's browser, not its whole computer (`controlRefusal`), as its words' key. */
export const browserOnlyWhy = (status: Pick<DesktopStatus, "controlRefusal"> | null | undefined) =>
  status?.controlRefusal === "owner_plan"
    ? ("desktop.browserOnly.plan" as const)
    : status?.controlRefusal === "role"
      ? ("desktop.browserOnly.role" as const)
      : ("desktop.browserOnly.other" as const);

/**
 * "Quer assumir o controle?" over the agent's screen while watching, on the web and the phone. `browser`: this person
 * may take the agent's browser where its screen isn't theirs; `working`: the agent is at work and pauses for it.
 */
export function askControlWords(
  status: Pick<DesktopStatus, "canControl" | "controlRefusal"> | null | undefined,
  browser: boolean,
  working: boolean,
) {
  const mayTake = Boolean(status?.canControl) || browser;
  const browserOnly = !status?.canControl && browser;
  return {
    mayTake,
    browserOnly,
    title: !mayTake
      ? ("desktop.ask.watching" as const)
      : browserOnly
        ? ("desktop.ask.titleBrowser" as const)
        : ("desktop.ask.title" as const),
    help: browserOnly ? browserOnlyWhy(status) : mayTake && working ? ("desktop.ask.working" as const) : null,
  };
}

/**
 * Which way control is switching over the last picture, or null: the person's own step on its way (`taking`,
 * `returning`), or the screen's session (`session`, null until one opens) still in the other mode than `mode`.
 */
export function desktopSwitch(s: {
  taking: boolean;
  returning: boolean;
  mode: DesktopMode;
  session: DesktopMode | null;
}): "taking" | "returning" | null {
  if (s.taking || (s.mode === "control" && s.session === "watch")) return "taking";
  if (s.returning || (s.mode === "watch" && s.session === "control")) return "returning";
  return null;
}

/** The agent's screen as this person sees it; `poll`: ask again this often (nothing else says when it is handed back). */
export const useDesktopStatus = (
  orgId: string,
  agentId: string,
  options: { enabled?: boolean; poll?: number | false } = {},
) => {
  const api = useApi();
  const seat = useSeat(agentId);
  return useQuery({
    queryKey: keys.agentDesktop(orgId, screenId(agentId, seat)),
    queryFn: () => api.desktop.status(orgId, agentId, seat),
    enabled: options.enabled ?? true,
    retry: false,
    refetchInterval: options.poll ?? false,
  });
};

/**
 * What the agent keeps running on its computer (ADR 0176), for whoever may watch it (403 otherwise); a `machine.holds`
 * event asks again.
 */
export const useAgentHolds = (orgId: string, agentId: string, options: { enabled?: boolean } = {}) => {
  const api = useApi();
  return useQuery({
    queryKey: keys.agentHolds(orgId, agentId),
    queryFn: () => api.desktop.holds(orgId, agentId),
    enabled: options.enabled ?? true,
    retry: false,
  });
};

/** A person's Stop on one of them: the list is read again however it went. Its caller says a failure. */
export function useStopHold(orgId: string, agentId: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    meta: { silent: true },
    mutationFn: (holdId: string) => api.desktop.stopHold(orgId, agentId, holdId),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.agentHolds(orgId, agentId) }),
  });
}

/** How often the picture of an agent's screen is asked again while it works there. */
export const PICTURE_WORKING_MS = 5_000;
/** While nothing moves there, or there is no picture to show. */
export const PICTURE_IDLE_MS = 30_000;

/**
 * Whether the picture is asked at all: only while it is on the person's screen, and of a screen that runs, so nobody
 * looking at a DM ever starts a stopped one.
 */
export const asksPicture = (shown: boolean, status: Pick<DesktopStatus, "available" | "running"> | null) =>
  shown && status?.available === true && status.running;

export const pictureRefreshMs = (working: boolean, last: DesktopPictureView | undefined) =>
  working && last?.picture ? PICTURE_WORKING_MS : PICTURE_IDLE_MS;

/** A recent picture of the agent's screen, never a stream: see `asksPicture` for `enabled`. */
export const useDesktopPicture = (orgId: string, agentId: string, options: { enabled: boolean; working: boolean }) => {
  const api = useApi();
  const seat = useSeat(agentId);
  return useQuery({
    queryKey: keys.agentDesktopPicture(orgId, screenId(agentId, seat)),
    queryFn: () => api.desktop.picture(orgId, agentId, seat),
    enabled: options.enabled,
    retry: false,
    refetchInterval: (q) => pictureRefreshMs(options.working, q.state.data),
  });
};

// ── The browser card on the agent's screen (ADR 0058 §7) ─────────────────────

/** How long a card's screen stays open after it leaves the view (the browser stream's own linger). */
export const SCREEN_LINGER_MS = 10_000;
/**
 * After the card's screen gave up, frames this long at most unless the status changes first; doubled each time it
 * gives up again on the same status (a cause that lasts: the screen full, the computer failing), up to
 * `SCREEN_REFUSAL_MAX_MS`.
 */
export const SCREEN_REFUSAL_MS = 120_000;
export const SCREEN_REFUSAL_MAX_MS = 900_000;

/** How long frames win after the card's screen gave up for the `n`-th time in a row on one status (from 0). */
export const screenRefusalMs = (n: number) => Math.min(SCREEN_REFUSAL_MS * 2 ** n, SCREEN_REFUSAL_MAX_MS);

/**
 * Whether the browser card shows the agent's whole screen instead of its browser's frames (ADR 0058 §7): its browser
 * runs on that screen, which runs and this person may watch now, and they hold neither the screen nor the browser
 * (whoever holds it drives on the frames, whose watch keeps their control alive). A card never starts a screen.
 */
export function browserShowsDesktop(
  status: DesktopStatus | null | undefined,
  o: { userId: string; holdsBrowser: boolean },
): boolean {
  return (
    !!status &&
    status.browserOnDesktop === true &&
    status.running &&
    !o.holdsBrowser &&
    status.controllerUserId !== o.userId &&
    desktopStatusState(status, o.userId) === null
  );
}

/** What of the status, once changed, lets a card that gave up try the screen again. */
export const browserScreenKey = (s: DesktopStatus) =>
  [s.available, s.running, s.startedAt, s.browserOnDesktop === true, s.controllerUserId, s.reason].join("|");

/** A card's screen in any state but these went back to frames. */
export const previewGivesUp = (state: DesktopViewState) => state !== "connecting" && state !== "live";

export interface BrowserScreen {
  /** Show the screen (and watch no frames). */
  desktop: boolean;
  /**
   * The viewer may be open now: `desktop` and on screen, or within `SCREEN_LINGER_MS` of leaving it, and the card of
   * this agent shown last in this app.
   */
  connect: boolean;
  /** The status answered or failed, or isn't asked: the frames path may start. */
  settled: boolean;
  status: ReturnType<typeof useDesktopStatus>;
  /**
   * The embedded viewer's state: a `previewGivesUp` one puts the card on frames until the key changes or the refusal
   * ends.
   */
  report: (state: DesktopViewState) => void;
}

/**
 * Which of one agent's cards shows its screen: one viewer per agent in this app (ADR 0058 §7), as its frames are one
 * watch. The card shown last wins; the others keep the screen's place until it leaves.
 */
const screenClaims = new Map<string, symbol[]>();
const claimListeners = new Set<() => void>();

function setScreenClaim(agentId: string, token: symbol, on: boolean) {
  const list = (screenClaims.get(agentId) ?? []).filter((t) => t !== token);
  if (on) list.push(token);
  if (list.length) screenClaims.set(agentId, list);
  else screenClaims.delete(agentId);
  for (const listener of claimListeners) listener();
}

function subscribeClaims(listener: () => void) {
  claimListeners.add(listener);
  return () => {
    claimListeners.delete(listener);
  };
}

/** True while `on`, and for `ms` after it turns false. */
function useLinger(on: boolean, ms: number) {
  const [kept, setKept] = useState(on);
  useEffect(() => {
    if (on) {
      setKept(true);
      return;
    }
    const timer = setTimeout(() => setKept(false), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on || kept;
}

/**
 * The browser card's choice between the agent's whole screen and its browser's frames (ADR 0058 §7), on the web and
 * the phone. `shown`: the card is on the person's screen (the viewer opens only then, and lingers a little after);
 * `poll`: ask the status again every 30 s (by default while shown); `holdsBrowser`: this person holds its browser.
 */
export function useBrowserScreen(
  orgId: string,
  agentId: string,
  o: { enabled: boolean; userId: string; shown: boolean; holdsBrowser: boolean; poll?: boolean },
): BrowserScreen {
  const status = useDesktopStatus(orgId, agentId, {
    enabled: o.enabled,
    poll: o.enabled && (o.poll ?? o.shown) ? PICTURE_IDLE_MS : false,
  });
  // A status that now fails for lack of access (or of the agent) shows nothing: React Query keeps the last good one.
  const lost = status.error instanceof ApiError && (status.error.status === 403 || status.error.status === 404);
  const data = lost ? undefined : status.data;
  const key = data ? browserScreenKey(data) : null;
  const keyRef = useRef(key);
  keyRef.current = key;
  const [refusal, setRefusal] = useState<{ key: string; at: number; n: number } | null>(null);
  const [, setTick] = useState(0);
  const refusalMs = refusal ? screenRefusalMs(refusal.n) : 0;
  const refused = refusal !== null && refusal.key === key && Date.now() - refusal.at < refusalMs;
  useEffect(() => {
    if (!refused || !refusal) return;
    // The refusal ends by itself: render again then, so the card tries the screen once more.
    const timer = setTimeout(() => setTick((n) => n + 1), Math.max(0, refusal.at + refusalMs - Date.now()));
    return () => clearTimeout(timer);
  }, [refused, refusal, refusalMs]);
  const report = useCallback((state: DesktopViewState) => {
    const current = keyRef.current;
    // Live again: the next refusal waits the shortest time.
    if (state === "live") setRefusal(null);
    else if (current !== null && previewGivesUp(state)) {
      setRefusal((was) => ({ key: current, at: Date.now(), n: was?.key === current ? was.n + 1 : 0 }));
    }
  }, []);
  const desktop = o.enabled && browserShowsDesktop(data, o) && !refused;
  const near = useLinger(o.shown, SCREEN_LINGER_MS);
  const wants = desktop && near;
  const [token] = useState(() => Symbol("screen"));
  useEffect(() => {
    if (!wants) return;
    setScreenClaim(agentId, token, true);
    return () => setScreenClaim(agentId, token, false);
  }, [wants, agentId, token]);
  const claimant = useSyncExternalStore(
    subscribeClaims,
    () => screenClaims.get(agentId)?.at(-1) ?? null,
    () => null,
  );
  return {
    desktop,
    connect: wants && claimant === token,
    settled: !o.enabled || status.isSuccess || status.isError,
    status,
    report,
  };
}
