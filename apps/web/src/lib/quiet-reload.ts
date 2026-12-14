/**
 * A tab a deploy left behind loads the new version while nobody looks at it. Production takes a new version many times
 * a day, and a stale tab (`app-version.ts`) reloaded on its next page change: the person came back, clicked a
 * conversation, and the whole page went to skeletons for two or three seconds while it booted again. Now the reload
 * happens while the tab is hidden, so coming back finds the new version already open; the reload on the next page
 * change stays only for a tab that never went out of sight (or couldn't reload then).
 *
 * Hidden is not enough: the reload waits while the page holds something a reload would lose or cut. A conversation is
 * the only place it happens, since its one unsaved thing, the composer's text, is kept on the device (`composer-drafts`)
 * and what waits to be sent survives a reload (`outbox.keep` in main.tsx); any other page may hold a form being filled.
 * It also waits for an open dialog, a write still on its way, a call, a recording or something playing (a computer's
 * screen in control is in a dialog).
 */
import { pendingShape } from "@/components/PagePending";

/** How long the tab stays hidden before it reloads: a glance at another tab and back sees nothing. */
export const QUIET_RELOAD_AFTER_MS = 15_000;

/** What the page is doing now, as `mayReloadQuietly` reads it. */
export interface QuietState {
  hidden: boolean;
  pathname: string;
  /** Writes on their way (TanStack's `isMutating`). */
  writing: number;
  /** A microphone, camera or screen in use, a call connected, or a sound or video playing. */
  media: boolean;
  dialog: boolean;
}

/** The pages that are a conversation: a channel, a DM or a thread. */
const CONVERSATIONS = new Set(["channel", "dm-agent", "dm-person", "thread"]);

/** Whether the tab may load the new version now, unseen. */
export function mayReloadQuietly(state: QuietState): boolean {
  if (!state.hidden || state.writing > 0 || state.media || state.dialog) return false;
  return CONVERSATIONS.has(pendingShape(state.pathname));
}

const captures = new Set<MediaStream>();
const peers = new Set<RTCPeerConnection>();
let watching = false;

/**
 * Notes the page's microphone, camera and screen captures and its calls (`getUserMedia`, `getDisplayMedia`,
 * `RTCPeerConnection`), wherever they start: a call, a dictation, a voice message or a screen recording.
 */
export function watchMediaInUse(win: Window & typeof globalThis = window) {
  if (watching) return;
  watching = true;
  const devices = win.navigator.mediaDevices;
  for (const name of ["getUserMedia", "getDisplayMedia"] as const) {
    const original = devices?.[name]?.bind(devices) as
      | ((c?: MediaStreamConstraints) => Promise<MediaStream>)
      | undefined;
    if (!original) continue;
    devices[name] = (async (constraints?: MediaStreamConstraints) => {
      const stream = await original(constraints);
      captures.add(stream);
      return stream;
    }) as never;
  }
  const Peer = win.RTCPeerConnection;
  if (Peer) {
    win.RTCPeerConnection = class extends Peer {
      constructor(...args: ConstructorParameters<typeof RTCPeerConnection>) {
        super(...args);
        peers.add(this);
      }
    } as typeof RTCPeerConnection;
  }
}

/** Whether a capture or a call is live, or a sound or video plays, now. */
export function mediaInUse(doc: Document = document): boolean {
  for (const stream of captures) {
    if (stream.getTracks().some((track) => track.readyState === "live")) return true;
    captures.delete(stream);
  }
  for (const peer of peers) {
    if (peer.connectionState === "connecting" || peer.connectionState === "connected") return true;
    if (peer.connectionState === "closed" || peer.connectionState === "failed") peers.delete(peer);
  }
  for (const el of doc.querySelectorAll<HTMLMediaElement>("audio, video")) if (!el.paused && !el.ended) return true;
  return false;
}

/** This page's state, for `mayReloadQuietly`. */
export function quietStateNow(writing: number, doc: Document = document): QuietState {
  return {
    hidden: doc.visibilityState === "hidden",
    pathname: doc.location?.pathname ?? "",
    writing,
    media: mediaInUse(doc),
    dialog: Boolean(doc.querySelector("dialog[open], [role='dialog'], [role='alertdialog']")),
  };
}
