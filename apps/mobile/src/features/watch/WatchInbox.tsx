import { useAgentStatuses, useDms, useLiveVoice, useMe, useSettings } from "@talos/client";
import { mayAsk } from "@talos/client/lib/audience";
import { previewBody } from "@talos/client/lib/message-body";
import { isRightHand } from "@talos/client/lib/right-hand";
import { brandName } from "@talos/i18n/brand";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { readCookie } from "@/lib/auth";
import { serverUrl, usePlace } from "@/lib/server";
import { useOrg } from "@/providers/org";
import { router } from "@/ui/navigation";
import { liveAgentColor, liveAgentOf, liveFace } from "../live-activity/face";
import { useDirectory } from "../shared/hooks";
import { pressTalk } from "../shortcuts/pending";
import {
  buildWatchPayload,
  faceKeyOf,
  parseWatchMessage,
  payloadFingerprint,
  signedOutWatchPayload,
  type WatchAgentInput,
  watchOpenOnPhoneHref,
} from "./logic";
import { watchBridge } from "./native";
import { clearWatchSession, onWatchSyncRequest, requestWatchSync, sendToWatch, useWatchSettings } from "./store";

export { clearWatchSession };

/** Sends the watch the current state again now (the settings screen's "Sync now"). */
export const syncWatchNow = requestWatchSync;

/** Faces already on the watch this launch, with the look they were drawn in: a changed look sends them again. */
const facesSent = new Map<string, string>();

/**
 * In the signed-in app, on an iPhone that can pair a watch: keeps the Apple Watch's state up to date (the session, the
 * workspace, its agents with their conversations and presence, the person's choices), sends each agent's face once,
 * and answers what the watch asks (a sync, a call handed to the phone).
 */
export function WatchInbox() {
  return watchBridge.available() ? <WatchSync /> : null;
}

function WatchSync() {
  const { t, i18n } = useTranslation();
  const { orgId, org, orgs, setOrgId } = useOrg();
  const place = usePlace();
  const me = useMe().data?.user ?? null;
  const dir = useDirectory();
  const dms = useDms(orgId).data;
  const statuses = useAgentStatuses(orgId).data;
  const voice = useLiveVoice(orgId).data;
  const orgSettings = useSettings(orgId).data;
  const settings = useWatchSettings();
  const [cookie, setCookie] = useState("");
  // A sync asked for (by the watch or the person) goes out even unchanged.
  const [asked, setAsked] = useState(0);
  const forced = useRef(0);
  const installed = useRef(watchBridge.status().watchAppInstalled);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a sync asked for reads the session's cookie again
  useEffect(() => {
    let live = true;
    void readCookie(place).then((c) => {
      if (live) setCookie(c);
    });
    return () => {
      live = false;
    };
  }, [place, asked]);

  const agents = useMemo(
    () =>
      dir.agents
        .filter((a) => mayAsk(org, a))
        .map((a) => ({ agent: a, kit: liveAgentOf(a) }))
        .map(({ agent, kit }): WatchAgentInput & { kit: typeof kit } => ({
          id: agent.id,
          name: agent.name,
          handle: agent.handle,
          role: agent.role ?? null,
          color: liveAgentColor(kit),
          rightHand: isRightHand(agent),
          kit,
        })),
    [dir.agents, org],
  );

  const payload = useMemo(
    () =>
      buildWatchPayload({
        server: serverUrl(),
        cookie,
        org: org ? { id: orgId, name: org.name } : null,
        me: me ? { id: me.id, name: me.name } : null,
        brand: brandName(),
        language: i18n.language,
        agents,
        dms: (dms ?? []).map((d) => ({
          channelId: d.channelId,
          with: d.with,
          unread: d.unread,
          preview: d.lastMessage
            ? previewBody(t, d.lastMessage.body, d.lastMessage.meta ?? null, d.lastMessage.mediaKind)
            : null,
        })),
        statuses: statuses ?? [],
        settings,
        liveVoice: { available: voice?.state === "ok", engine: voice?.engine ?? null },
        voiceMessages: orgSettings ? orgSettings.voiceMessages && orgSettings.voiceAvailable : false,
      }),
    [cookie, org, orgId, me, t, i18n.language, agents, dms, statuses, settings, voice, orgSettings],
  );

  // The directory still loading would send an empty team: the watch keeps what it had until it's known.
  useEffect(() => {
    if (dir.loading || !cookie) return;
    const force = forced.current !== asked;
    forced.current = asked;
    sendToWatch(JSON.stringify(payload), payloadFingerprint(payload), force);
  }, [payload, asked, dir.loading, cookie]);

  // Faces, a few at a time so the screen never stutters, and only to a watch that has the app.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-try sending faces when sync is requested or reachability changes
  useEffect(() => {
    if (!watchBridge.status().watchAppInstalled) return;
    let stopped = false;
    const shown = new Set((payload.agents ?? []).map((a) => a.id));
    void (async () => {
      for (const a of agents) {
        if (stopped) return;
        if (!shown.has(a.id)) continue;
        const key = faceKeyOf(a, a.kit.look);
        if (facesSent.get(a.id) === key) continue;
        const png = liveFace(a.kit, "ok", true);
        if (png && watchBridge.transferFace(a.id, png)) facesSent.set(a.id, key);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    })();
    return () => {
      stopped = true;
    };
  }, [agents, payload.agents, asked]);

  useEffect(() => {
    const again = () => setAsked((n) => n + 1);
    const offAsk = onWatchSyncRequest(again);
    const reach = watchBridge.onReachability((e) => {
      const nowInstalled = watchBridge.status().watchAppInstalled;
      const becameInstalled = nowInstalled && !installed.current;
      installed.current = nowInstalled;
      if (e.reachable || becameInstalled) again();
    });
    const heard = watchBridge.onMessage((raw) => {
      const msg = parseWatchMessage(raw);
      if (msg.type === "sync") again();
      // The watch hands its call to the phone: it opens as a button's press would, the microphone on.
      if (msg.type === "handoffCall") pressTalk({ org: msg.orgId ?? orgId, agent: msg.agentId, mode: "voice" }, true);
      // What only the phone can do (a sign-in in a browser, a password or code): its workspace first, then its screen.
      if (msg.type === "openOnPhone") {
        if (msg.orgId && msg.orgId !== orgId && orgs.some((o) => o.id === msg.orgId)) setOrgId(msg.orgId);
        router.push(watchOpenOnPhoneHref(msg) as never);
      }
    });
    return () => {
      offAsk();
      reach?.remove();
      heard?.remove();
    };
  }, [orgId, orgs, setOrgId]);

  return null;
}

/** Signed out: the watch forgets the session, and asks to sign in on the phone whenever it asks for the state. */
export function useWatchSignedOut(signedOut: boolean) {
  useEffect(() => {
    if (!signedOut || !watchBridge.available()) return;
    clearWatchSession();
    const again = () => {
      const payload = signedOutWatchPayload();
      sendToWatch(JSON.stringify(payload), payloadFingerprint(payload), true);
    };
    const heard = watchBridge.onMessage((raw) => {
      if (parseWatchMessage(raw).type === "sync") again();
    });
    const offAsk = onWatchSyncRequest(again);
    return () => {
      heard?.remove();
      offAsk();
    };
  }, [signedOut]);
}
