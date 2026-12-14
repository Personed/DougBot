import type { Agent, LiveVoiceRoom, Message } from "@talos/client";
import { useChannelLiveRoom, useLiveVoice } from "@talos/client";
import { keys } from "@talos/client/boot";
import { Button, Icon } from "@talos/ui";
import { useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useRealtimeConnection } from "@/realtime/live-context";
import { HandsetIcon } from "./icons";
import type { LiveVoiceRuntimeControls, LiveVoiceRuntimeSnapshot, Ring } from "./LiveVoiceRuntime";
import { IDLE_PREVIEW, type LiveVoiceApi, useLiveVoiceActions } from "./live-voice-context";
import type { VoicePreviewLike } from "./preview";

export { useLiveVoiceActions };

const LazyLiveVoiceRuntimeHost = lazy(() =>
  import("./LiveVoiceRuntime").then((m) => ({ default: m.LiveVoiceRuntimeHost })),
);
const LazyStartCallDialog = lazy(() => import("./LiveVoiceRuntime").then((m) => ({ default: m.StartCallDialog })));
const LazyNeedsKeyDialog = lazy(() => import("./LiveVoiceRuntime").then((m) => ({ default: m.NeedsKeyDialog })));

export function NeedsKeyDialog({ name, onClose }: { name: string; onClose: () => void }) {
  return (
    <Suspense fallback={null}>
      <LazyNeedsKeyDialog name={name} onClose={onClose} />
    </Suspense>
  );
}

function useLiveVoiceController() {
  const { org } = useOrg();
  const qc = useQueryClient();
  const connection = useRealtimeConnection();
  const status = useLiveVoice(org.id);

  const [runtimeNeeded, setRuntimeNeeded] = useState(false);
  const [ring, setRing] = useState<Ring | null>(null);
  const [snapshot, setSnapshot] = useState<LiveVoiceRuntimeSnapshot>({
    room: null,
    roomChannel: null,
    agentCall: null,
  });

  const controlsRef = useRef<LiveVoiceRuntimeControls | null>(null);
  const pendingRef = useRef<((controls: LiveVoiceRuntimeControls) => void)[]>([]);
  const realPreviewRef = useRef<VoicePreviewLike | null>(null);
  const previewListenersRef = useRef<Set<() => void>>(new Set());
  const previewUnsubRef = useRef<(() => void) | null>(null);

  const runWithControls = useCallback((task: (controls: LiveVoiceRuntimeControls) => void) => {
    const controls = controlsRef.current;
    if (controls) {
      task(controls);
      return;
    }
    pendingRef.current.push(task);
    setRuntimeNeeded(true);
  }, []);

  const flushPending = useCallback(() => {
    const controls = controlsRef.current;
    if (!controls || pendingRef.current.length === 0) return;
    const tasks = pendingRef.current;
    pendingRef.current = [];
    for (const task of tasks) task(controls);
  }, []);

  const attachPreview = useCallback((next: VoicePreviewLike) => {
    previewUnsubRef.current?.();
    realPreviewRef.current = next;
    previewUnsubRef.current = next.subscribe(() => {
      for (const listener of previewListenersRef.current) listener();
    });
    for (const listener of previewListenersRef.current) listener();
  }, []);

  useEffect(() => () => previewUnsubRef.current?.(), []);

  useEffect(
    () =>
      connection?.onUserEvent((e) => {
        const event = e as { type: string; room?: LiveVoiceRoom; [key: string]: unknown };
        if (event.type === "live.room" && event.room) {
          const next = event.room;
          qc.setQueryData(keys.liveRoom(org.id, next.channelId), next.status === "live" ? next : null);
        } else if (event.type === "live.ring" && typeof event.channelId === "string") {
          setRuntimeNeeded(true);
          setRing({
            roomId: String(event.roomId),
            channelId: event.channelId,
            channelName: typeof event.channelName === "string" ? event.channelName : null,
            byName: typeof event.byName === "string" ? event.byName : "",
            byUserId: typeof event.byUserId === "string" ? event.byUserId : "",
          });
        }
      }),
    [connection, qc, org.id],
  );

  const preview = useMemo<VoicePreviewLike>(
    () => ({
      subscribe: (fn) => {
        previewListenersRef.current.add(fn);
        return () => {
          previewListenersRef.current.delete(fn);
        };
      },
      getState: () => realPreviewRef.current?.getState() ?? IDLE_PREVIEW,
      fellBack: (agentId, voice) => realPreviewRef.current?.fellBack(agentId, voice) ?? null,
      isOn: (agentId, voice) => realPreviewRef.current?.isOn(agentId, voice) ?? false,
      toggle: (agentId, voice) => runWithControls((c) => c.preview.toggle(agentId, voice)),
      stop: () => realPreviewRef.current?.stop(),
    }),
    [runWithControls],
  );

  const startRoom = useCallback(
    (channelId: string, agentIds: string[], title: string, options?: { topic?: string | null; invite?: string[] }) =>
      runWithControls((c) => c.startRoom(channelId, agentIds, title, options)),
    [runWithControls],
  );

  const callAgent = useCallback(
    (agentId: string, channelId: string) => runWithControls((c) => c.callAgent(agentId, channelId)),
    [runWithControls],
  );

  const listen = useCallback((message: Message) => runWithControls((c) => c.listen(message)), [runWithControls]);

  // A read that failed lets the call try: the server refuses it with its own words when there is truly no key.
  const known = status.data !== undefined || status.isError;
  const available = status.data ? status.data.state === "ok" : status.isError;
  const value = useMemo<LiveVoiceApi>(
    () => ({
      available,
      known,
      room: snapshot.room,
      roomChannel: snapshot.roomChannel,
      startRoom,
      callAgent,
      callAgentOr: (agentId, channelId, needsKey) => (available || !known ? callAgent(agentId, channelId) : needsKey()),
      agentCall: snapshot.agentCall,
      listen,
      preview,
    }),
    [available, known, snapshot, startRoom, callAgent, listen, preview],
  );

  const host = runtimeNeeded ? (
    <Suspense fallback={null}>
      <LazyLiveVoiceRuntimeHost
        ring={ring}
        onClearRing={() => setRing(null)}
        controlsRef={controlsRef}
        onSnapshot={setSnapshot}
        onPreviewReady={attachPreview}
        onReady={flushPending}
      />
    </Suspense>
  ) : null;

  return { value, host };
}

/** Lazy runtime bridge mounted inside `DeferredLiveVoiceProvider` without remounting consumers. */
export function LiveVoiceBridge({ onSync }: { onSync: (api: LiveVoiceApi) => void }) {
  const { value, host } = useLiveVoiceController();
  useEffect(() => {
    onSync(value);
  }, [onSync, value]);
  return host;
}

/**
 * The header's call button: "Entrar" while the conversation's room is live, else a phone that starts one (with the
 * agents picked; in an agent's DM, that agent).
 */
export function CallButton({
  channelId,
  title,
  agents,
  dmAgent,
  variant = "header",
}: {
  channelId: string;
  /** The conversation's name as its header shows it ("#geral", or the person or agent of a DM). */
  title: string;
  agents: Agent[];
  dmAgent?: Agent;
  /**
   * `composer`: the green waveform at the composer's end (docs/adr/doug-0055-redesign-vidro.md); with no voice engine
   * it still shows, and says why and how to turn it on.
   */
  variant?: "header" | "composer";
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const live = useLiveVoiceActions();
  const room = useChannelLiveRoom(org.id, channelId, Boolean(live));
  const [picking, setPicking] = useState(false);
  const [needsKey, setNeedsKey] = useState(false);
  if (!live) return null;
  const inThisCall = live.roomChannel === channelId && live.room?.getState().phase === "live";
  const current = room.data;
  if (current && !inThisCall) {
    return (
      <Button size="sm" variant="primary" className="lv-join" onClick={() => live.startRoom(channelId, [], title)}>
        <HandsetIcon />
        {t("liveVoice.call.join", { count: current.people.length })}
      </Button>
    );
  }
  const start = () => {
    if (dmAgent) live.callAgentOr(dmAgent.id, channelId, () => setNeedsKey(true));
    else if (agents.length) setPicking(true);
    else live.startRoom(channelId, [], title);
  };
  return (
    <>
      <button
        type="button"
        className={variant === "composer" ? "vd-voice" : "ac-btn ac-btn--ghost ac-btn--icon channel__icon"}
        aria-label={dmAgent ? t("liveVoice.call.callAgent", { name: dmAgent.name }) : t("liveVoice.call.start")}
        title={dmAgent ? t("liveVoice.call.callAgent", { name: dmAgent.name }) : t("liveVoice.call.start")}
        disabled={inThisCall || Boolean(dmAgent && live.agentCall && live.agentCall.getState().phase !== "ended")}
        onClick={start}
      >
        {variant === "composer" && (dmAgent || agents.length > 0) ? (
          <Icon name="waveform" size={20} />
        ) : (
          <HandsetIcon />
        )}
      </button>
      {needsKey && (
        <Suspense fallback={null}>
          <LazyNeedsKeyDialog name={dmAgent?.name ?? ""} onClose={() => setNeedsKey(false)} />
        </Suspense>
      )}
      {picking && (
        <Suspense fallback={null}>
          <LazyStartCallDialog
            agents={agents}
            available={live.available}
            onClose={() => setPicking(false)}
            onStart={(ids, options) => {
              setPicking(false);
              live.startRoom(channelId, ids, title, options);
            }}
          />
        </Suspense>
      )}
    </>
  );
}
