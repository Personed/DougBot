/**
 * The notch window (`Notch.tsx`): mounts the sleek pure-obsidian Dynamic Island (`src/notch/DynamicIsland.tsx`)
 * inside Electron's non-activating `type: "panel"` window (hardware camera notch on MacBooks or floating top capsule
 * pill on unnotched/external displays).
 *
 * Design principles:
 * - Zero `backdrop-filter`, zero 1 s idle/dashboard polling timers, and lightweight static SVG avatars (`staticSvg`)
 *   so this helper panel never initializes WebGL2 or heavy compositor blurs.
 * - Idle: folds cleanly into the MacBook notch (or sits quietly as a minimal pill on external displays), grows gently
 *   on hover with an animated greeting mark, and brings DougBot forward on click (`notchOpenApp`).
 * - Active: fuses local runner tasks/computer-use + remote/Cloud runs (`onIslandWorking`) and live workspace
 *   notifications (`onIslandMessage` / `onIslandRead`), allowing inline question quick-picks, pill replies, routine
 *   approvals, and one-click run cancellation without leaving the active app.
 */
import "../notch/dynamic-island.css";
import type { ControlAgent } from "@talos/adapters/runner-control";
import { DougFace, type Expression, Icon } from "@talos/ui";
import {
  type ComponentProps,
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { useHost, useSnapshot, useStore } from "../app";
import { saidText } from "../control/activity";
import { siteLink } from "../control/browser";
import { finishedOf, type NotchHelp, type NotchState, type NotchWork, notchStateOf } from "../control/notch";
import { homeServer } from "../control/server";
import type { Home } from "../control/store";
import { agentOf, usePending } from "../hooks";
import type { IslandMessage, IslandRosterAgent, IslandWorkingAgent, NotchInfo } from "../host/types";
import {
  DYNAMIC_ISLAND_COMPACT_EAR_TRACK_WIDTH,
  DynamicIsland,
  type DynamicIslandSharedMotion,
  type DynamicIslandStateChangeReason,
  type DynamicIslandViewState,
} from "../notch/DynamicIsland";
import { DynamicIslandIdentity } from "../notch/DynamicIslandIdentity";
import {
  animateModeLayers,
  captureModeLayerStates,
  clearPrimedModeLayerPositions,
  type IslandModeSwapSlot,
  type ModeSwapPoint,
  modeSourceAnchors,
  modeSwapElementSize,
  primeCompactModeLayerPositions,
  restoreModeTransitionFocus,
  waitForAnimations,
} from "../notch/mode-motion";
import { prefersReducedMotion } from "../notch/spring-motion";
import { AgentFace, BrandFace } from "../ui/bits";
import { clock, since } from "../ui/time";

const TALOS_COMPACT_HOVER_MOTION = {
  leadingScale: 1.22,
  trailingScale: 1.08,
  outwardTranslateX: 10,
  translateY: 4,
} as const;

type BadgeKind = "working" | "message" | "question" | "approval" | "failed" | "takeover";
type PresentationMode = BadgeKind | "paused" | "done" | "idle";

interface AgentIdentity {
  id: string;
  name: string;
  look?: ControlAgent["look"];
}

interface DoneWork {
  work: NotchWork;
  ms: number;
}

interface MergedWorkItem {
  key: string;
  agent: AgentIdentity;
  task: string;
  home?: Home;
  local?: NotchWork;
  remote?: IslandWorkingAgent;
  macDesktop?: boolean;
  use?: "computer" | "browser";
}

interface CompactStatus {
  faces: AgentIdentity[];
  name: string | null;
  badge: BadgeKind | "paused" | "done";
  label: string;
}

interface Presentation {
  mode: PresentationMode;
  status: CompactStatus | null;
  message: IslandMessage | null;
  done: DoneWork | null;
  state: NotchState;
  work: MergedWorkItem[];
  usingComputer: boolean;
}

const COMPACT = {
  avatar: 20,
  gap: 6,
  overlap: 6,
  edge: 12,
  badgeChrome: 32,
  nameMax: 72,
  notch: 192,
  min: 360,
  max: 412,
} as const;

const ISLAND_COMPACT = {
  min: 212,
  max: 308,
  inlinePad: 16,
} as const;

const MAX_DISPLAY_WORKING = 3;
const DONE_MS = 5_000;
const MESSAGE_MS = 12_000;
const SENT_MS = 1_200;

const SHARED_BASE_WIDTH = { notch: 412, island: 280 } as const;
const WORKING_NOTCH_EARS_WIDTH = 224;
const WORKING_ISLAND_WIDTH = 248;
const IDENTITY_SHARED_LEADING = {
  notch: { x: -54.5, y: 49.5, scale: 35 / COMPACT.avatar },
  island: { x: -113, y: 51, scale: 38 / COMPACT.avatar },
} as const;
const STATUS_SHARED_TRAILING = {
  notch: { x: 33.75, y: 49.5, scale: 1.08 },
  island: { x: 124, y: 51, scale: 1.08 },
} as const;

const DOUG_IDENTITY_NAMES = new Set(["talos", "doug", "doug boss", "dougboss", "doug-boss", "dougbot"]);

function normalizeAgentName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function isDougIdentity(face: { id?: string; name: string } | undefined): boolean {
  if (!face?.id) return true;
  return DOUG_IDENTITY_NAMES.has(normalizeAgentName(face.name));
}

function isAttentionMode(mode: PresentationMode): boolean {
  return mode === "takeover" || mode === "approval" || mode === "question" || mode === "failed";
}

function attentionMotionClass(badge: CompactStatus["badge"]): string {
  if (badge === "takeover") return "notch-attention-avatar notch-attention-help";
  if (badge === "approval") return "notch-attention-avatar notch-attention-approval";
  if (badge === "question") return "notch-attention-avatar notch-attention-question";
  if (badge === "failed") return "notch-attention-avatar notch-attention-failed";
  if (badge === "done") return "notch-attention-avatar notch-done-pop";
  return "";
}

function dougFaceForBadge(badge: CompactStatus["badge"]): NonNullable<ComponentProps<typeof DougFace>["face"]> {
  if (badge === "question") return "thinking";
  if (badge === "done" || badge === "message") return "happy";
  return "surprised";
}

function agentExpressionForBadge(badge: CompactStatus["badge"]): Expression | undefined {
  if (badge === "takeover" || badge === "approval") return "surprised";
  if (badge === "failed") return "dizzy";
  if (badge === "done" || badge === "message") return "happy";
  return undefined;
}

export function Notch() {
  const { t, i18n } = useTranslation();
  const host = useHost();
  const snap = useSnapshot();
  const homes = snap.homes;
  const state = notchStateOf(homes);

  const [info, setInfo] = useState<NotchInfo | null>(null);
  const [viewState, setViewState] = useState<DynamicIslandViewState>("compact");
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [done, setDone] = useState<DoneWork | null>(null);
  const [message, setMessage] = useState<IslandMessage | null>(null);
  const [remoteWorking, setRemoteWorking] = useState<IslandWorkingAgent[]>([]);
  const [remoteAgents, setRemoteAgents] = useState<IslandRosterAgent[]>([]);
  const [hoverResetKey, setHoverResetKey] = useState(0);
  const [held, setHeld] = useState(false);

  const pointerInsideRef = useRef(false);
  const focusInsideRef = useRef(false);
  const keyboardInsideRef = useRef(false);
  const queuedMessageRef = useRef<IslandMessage | null | undefined>(undefined);
  const viewStateRef = useRef<DynamicIslandViewState>(viewState);
  viewStateRef.current = viewState;
  const pinnedRef = useRef(pinned);
  pinnedRef.current = pinned;
  const heldRef = useRef(held);
  heldRef.current = held;
  const activeMessageRef = useRef<IslandMessage | null>(message);
  activeMessageRef.current = message;
  const peekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Subscribe to remote/Cloud active runs & bot roster BEFORE calling notchInfo() so startup pushes never race.
  useEffect(() => host.onIslandWorking(setRemoteWorking), [host]);
  useEffect(() => host.onIslandAgents(setRemoteAgents), [host]);

  // Refresh notch/display geometry on mount, macOS screen changes, and visibility return (no polling timer).
  useEffect(() => {
    let live = true;
    const ask = () =>
      host
        .notchInfo()
        .then((next) => {
          if (live) setInfo((cur) => (sameNotch(cur, next) ? cur : next));
        })
        .catch(() => {});
    ask();
    const unlistenScreen = host.onNotchScreen?.(ask);
    const onVisible = () => {
      if (document.visibilityState === "visible") ask();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      live = false;
      unlistenScreen?.();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [host]);

  const haptic = useCallback(() => {
    void host.notchHaptic().catch(() => {});
  }, [host]);

  const syncInteractive = useCallback(
    (expandedOverride?: boolean) => {
      const expandedNow = expandedOverride ?? viewStateRef.current === "expanded";
      const interactive = pointerInsideRef.current || keyboardInsideRef.current;
      return host.notchInteractive(interactive, interactive && keyboardInsideRef.current, expandedNow).catch(() => {});
    },
    [host],
  );

  // Keep native panel bounds in sync whenever expanded state flips.
  useEffect(() => {
    void syncInteractive(viewState === "expanded");
  }, [syncInteractive, viewState]);

  const applyQueuedMessage = useCallback(() => {
    const queued = queuedMessageRef.current;
    if (queued === undefined) return;
    queuedMessageRef.current = undefined;
    setMessage(queued);
  }, []);

  // Queue incoming notifications only while the user is typing/holding or deciding an open critical item.
  useEffect(
    () =>
      host.onIslandMessage((incoming) => {
        const locking =
          viewStateRef.current === "expanded" &&
          (heldRef.current || keyboardInsideRef.current || isCriticalMessage(activeMessageRef.current));
        if (locking) {
          queuedMessageRef.current = incoming;
          return;
        }
        queuedMessageRef.current = undefined;
        setMessage(incoming);
      }),
    [host],
  );

  // Drop active/queued notification at once when read or dismissed in the main chat, inbox, or mobile app.
  useEffect(() => {
    return host.onIslandRead((readId) => {
      if (queuedMessageRef.current && queuedMessageRef.current.id === readId) {
        queuedMessageRef.current = undefined;
      }
      if (readId !== activeMessageRef.current?.id) return;
      setMessage(null);
      setHeld(false);
      setPinned(false);
      focusInsideRef.current = false;
      keyboardInsideRef.current = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      setViewState("compact");
      void syncInteractive(false);
      applyQueuedMessage();
    });
  }, [applyQueuedMessage, host, syncInteractive]);

  const dropMessage = useCallback(() => {
    setMessage(null);
    setHeld(false);
    setPinned(false);
    focusInsideRef.current = false;
    keyboardInsideRef.current = false;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setViewState("compact");
    void syncInteractive(false);
    applyQueuedMessage();
  }, [applyQueuedMessage, syncInteractive]);

  // Auto-collapse unhovered expanded panels after 12 s unless holding/typing.
  useEffect(() => {
    if (viewState !== "expanded" || pinned || held || hovered) return;
    const timer = setTimeout(() => {
      if (keyboardInsideRef.current && isTextField(document.activeElement)) return;
      focusInsideRef.current = false;
      keyboardInsideRef.current = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      setViewState("compact");
      void syncInteractive(false);
      applyQueuedMessage();
    }, MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [applyQueuedMessage, held, hovered, pinned, syncInteractive, viewState]);

  // Track finished local jobs to show the brief 5 s "done" peek when transitioning to idle.
  const workKeys = state.work.map((w) => w.key).join("|");
  const lastWorkRef = useRef<NotchWork[] | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: react to active local work membership transitions
  useEffect(() => {
    const before = lastWorkRef.current;
    lastWorkRef.current = state.work;
    if (before === null) return;
    const ended = finishedOf(before, state.work, Date.now());
    if (ended && state.kind === "idle" && remoteWorking.length === 0) {
      setDone(ended);
      if (peekTimerRef.current) clearTimeout(peekTimerRef.current);
      peekTimerRef.current = setTimeout(() => setDone(null), DONE_MS);
    } else if (state.work.length > 0 || remoteWorking.length > 0) {
      if (peekTimerRef.current) clearTimeout(peekTimerRef.current);
      peekTimerRef.current = null;
      setDone(null);
    }
  }, [workKeys, remoteWorking.length]);

  useEffect(
    () => () => {
      if (peekTimerRef.current) clearTimeout(peekTimerRef.current);
    },
    [],
  );

  const mergedWork = useMemo(() => {
    const homeById = new Map(homes.map((h) => [h.homeId, h]));
    const byAgent = new Map<string, MergedWorkItem>();
    const anonymous: MergedWorkItem[] = [];

    for (const w of state.work) {
      const home = homeById.get(w.homeId);
      const who = w.agent ? agentOf(home, w.agent) : { id: "", name: t("desktop.notch.someAgent") };
      const detail = w.macDesktop
        ? t("desktop.notch.computerHint")
        : saidText(t, w, (iso) => clock(iso, i18n.language, new Date())) || w.where || w.summary;
      const item: MergedWorkItem = {
        key: w.key,
        agent: who,
        task: detail,
        home,
        local: w,
        macDesktop: w.macDesktop,
        use: w.use,
      };
      if (!w.agent?.id) {
        anonymous.push(item);
      } else if (!byAgent.has(w.agent.id)) {
        byAgent.set(w.agent.id, item);
      }
    }

    for (const r of remoteWorking) {
      if (byAgent.has(r.agent.id)) continue;
      byAgent.set(r.agent.id, {
        key: `remote:${r.server}:${r.orgId}:${r.runId}`,
        agent: {
          id: r.agent.id,
          name: r.agent.name,
          ...(r.agent.look !== undefined ? { look: r.agent.look as ControlAgent["look"] } : {}),
        },
        task: r.task,
        remote: r,
      });
    }

    return [...byAgent.values(), ...anonymous].slice(0, MAX_DISPLAY_WORKING);
  }, [homes, i18n.language, remoteWorking, state.work, t]);

  const launcherAgents = useMemo<IslandRosterAgent[]>(() => {
    if (remoteAgents.length > 0) return remoteAgents;
    const fallback: IslandRosterAgent[] = [];
    const seen = new Set<string>();
    for (const home of homes) {
      const server = homeServer(home);
      const orgId = home.status?.org?.id;
      if (!server || !orgId) continue;
      for (const agent of home.status?.agents ?? []) {
        const key = `${server}:${orgId}:${agent.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const look = agent.look as ControlAgent["look"] | undefined;
        fallback.push({
          server,
          orgId,
          agent: {
            id: agent.id,
            name: agent.name,
            ...(look ? { look } : {}),
          },
          link: `/org/${encodeURIComponent(orgId)}/dm/agent/${encodeURIComponent(agent.id)}`,
        });
      }
    }
    fallback.sort((a, b) => Number(isDougIdentity(b.agent)) - Number(isDougIdentity(a.agent)));
    return fallback.slice(0, 24);
  }, [homes, remoteAgents]);

  const targetPresentation = buildPresentation(homes, state, mergedWork, message, done, t);

  const resetNotchInteraction = useCallback(
    (keepPinned = false) => {
      pointerInsideRef.current = false;
      focusInsideRef.current = false;
      keyboardInsideRef.current = false;
      setHovered(false);
      setHeld(false);
      if (keepPinned && pinnedRef.current && viewStateRef.current === "expanded") {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        void host.notchInteractive(false, false, true).catch(() => {});
        return;
      }
      setPinned(false);
      setViewState("compact");
      setHoverResetKey((k) => k + 1);
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      void host.notchInteractive(false, false, false).catch(() => {});
      applyQueuedMessage();
    },
    [applyQueuedMessage, host],
  );

  useEffect(
    () =>
      host.onNotchHoverReset?.(() => {
        if (keyboardInsideRef.current && isTextField(document.activeElement)) return;
        resetNotchInteraction();
      }),
    [host, resetNotchInteraction],
  );

  // Collapse automatically if everything returns to idle while unhovered and unlocked.
  useEffect(() => {
    if (viewState === "expanded" && targetPresentation.mode === "idle" && !hovered && !pinned && !held) {
      focusInsideRef.current = false;
      keyboardInsideRef.current = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      setViewState("compact");
      void syncInteractive(false);
    }
  }, [held, hovered, pinned, syncInteractive, targetPresentation.mode, viewState]);

  // Drop hover/focus immediately on window blur so outside clicks stay click-through.
  useEffect(() => {
    const onBlur = () => resetNotchInteraction(true);
    window.addEventListener("blur", onBlur);
    return () => window.removeEventListener("blur", onBlur);
  }, [resetNotchInteraction]);

  // Synchronized mode-swap controller (`src/notch/mode-motion.ts`).
  const targetPresentationRef = useRef(targetPresentation);
  targetPresentationRef.current = targetPresentation;
  const presentationKey = [
    targetPresentation.mode,
    targetPresentation.message?.id ?? "",
    targetPresentation.message?.unread ?? 0,
    targetPresentation.done?.work.key ?? "",
    targetPresentation.state.help[0]?.request ?? "",
    targetPresentation.usingComputer ? 1 : 0,
    targetPresentation.status?.badge ?? "",
    targetPresentation.status?.label ?? "",
    targetPresentation.status?.name ?? "",
    targetPresentation.status?.faces.map((f) => f.id).join(",") ?? "",
    targetPresentation.work.map((w) => `${w.key}:${w.task}`).join("|"),
  ].join("\u0001");

  const [renderedPresentation, setRenderedPresentation] = useState<Presentation>(targetPresentation);
  const [compactLayoutPresentation, setCompactLayoutPresentation] = useState<Presentation>(targetPresentation);
  const [outgoingPresentation, setOutgoingPresentation] = useState<Presentation>();
  const [modeTransitioning, setModeTransitioning] = useState(false);

  const transitionRootRef = useRef<HTMLDivElement>(null);
  const modeAnimationsRef = useRef<Animation[]>([]);
  const modeTransitionVersionRef = useRef(0);
  const modeTransitionFrameRef = useRef<number | undefined>(undefined);
  const previousPresentationRef = useRef<Presentation>(targetPresentation);
  const renderedPresentationRef = useRef<Presentation>(renderedPresentation);
  renderedPresentationRef.current = renderedPresentation;
  const compactLayoutPresentationRef = useRef<Presentation>(compactLayoutPresentation);
  compactLayoutPresentationRef.current = compactLayoutPresentation;
  const modeTransitioningRef = useRef(modeTransitioning);
  modeTransitioningRef.current = modeTransitioning;

  const scheduleModeTransitionFrame = useCallback((version: number, callback: () => void) => {
    modeTransitionFrameRef.current = requestAnimationFrame(() => {
      modeTransitionFrameRef.current = undefined;
      if (version !== modeTransitionVersionRef.current) return;
      callback();
    });
  }, []);

  const cancelModeTransition = useCallback(() => {
    if (modeTransitionFrameRef.current !== undefined) {
      cancelAnimationFrame(modeTransitionFrameRef.current);
      modeTransitionFrameRef.current = undefined;
    }
    for (const anim of modeAnimationsRef.current) anim.cancel();
    modeAnimationsRef.current = [];
    clearPrimedModeLayerPositions(transitionRootRef.current ?? undefined);
    modeTransitioningRef.current = false;
  }, []);

  const finishModeTransition = useCallback((version: number) => {
    if (version !== modeTransitionVersionRef.current) return;
    const completed = modeAnimationsRef.current;
    modeAnimationsRef.current = [];
    const root = transitionRootRef.current;
    if (root) {
      for (const el of root.querySelectorAll<HTMLElement>(".dynamic-island-mode-layer, [data-island-motion-content]")) {
        el.style.removeProperty("opacity");
        el.style.removeProperty("filter");
        el.style.removeProperty("transform");
      }
    }
    modeTransitioningRef.current = false;
    setOutgoingPresentation(undefined);
    setModeTransitioning(false);
    queueMicrotask(() => {
      for (const anim of completed) anim.cancel();
    });
  }, []);

  useEffect(() => {
    if (
      viewState === "compact" &&
      !modeTransitioning &&
      !sameCompactLayout(compactLayoutPresentation, renderedPresentation)
    ) {
      setCompactLayoutPresentation(renderedPresentation);
    }
  }, [compactLayoutPresentation, modeTransitioning, renderedPresentation, viewState]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: presentationKey captures every presentation change cleanly without object-identity loops
  useLayoutEffect(() => {
    const next = targetPresentationRef.current;
    const prev = previousPresentationRef.current;
    previousPresentationRef.current = next;

    const isUrgentArrival =
      isAttentionMode(next.mode) &&
      (prev.mode !== next.mode ||
        (next.message?.id !== undefined && next.message.id !== prev.message?.id) ||
        (next.mode === "takeover" && next.state.help[0]?.request !== prev.state.help[0]?.request));
    if (isUrgentArrival) haptic();

    if (prev.mode === next.mode) {
      setRenderedPresentation(next);
      if (
        !modeTransitioningRef.current &&
        viewStateRef.current === "compact" &&
        !sameCompactLayout(compactLayoutPresentationRef.current, next)
      ) {
        setCompactLayoutPresentation(next);
      }
      return;
    }

    const root = transitionRootRef.current ?? undefined;
    const outgoing = renderedPresentationRef.current;
    const capturedLayers = captureModeLayerStates(root);
    const sourceAnchors = modeSourceAnchors(capturedLayers, outgoing.mode);
    const sourceSize = modeSwapElementSize(root?.querySelector<HTMLElement>(".dynamic-island-shell"));
    restoreModeTransitionFocus(root);
    cancelModeTransition();

    const transitionVersion = modeTransitionVersionRef.current + 1;
    modeTransitionVersionRef.current = transitionVersion;
    modeTransitioningRef.current = true;
    setOutgoingPresentation(outgoing);
    setRenderedPresentation(next);
    setModeTransitioning(true);

    const startTransition = (primedOffsets: ReadonlyMap<HTMLElement, ModeSwapPoint>) => {
      if (transitionVersion !== modeTransitionVersionRef.current) return;
      const currentRoot = transitionRootRef.current ?? undefined;
      const nextAnimations = animateModeLayers(
        currentRoot,
        capturedLayers,
        sourceAnchors,
        sourceSize,
        primedOffsets,
        prefersReducedMotion(),
      );
      clearPrimedModeLayerPositions(currentRoot);
      modeAnimationsRef.current = nextAnimations;
      if (nextAnimations.length === 0) {
        finishModeTransition(transitionVersion);
        return;
      }
      void waitForAnimations(nextAnimations).then(() => finishModeTransition(transitionVersion));
    };

    scheduleModeTransitionFrame(transitionVersion, () => {
      flushSync(() => {
        setCompactLayoutPresentation(next);
      });
      if (viewStateRef.current === "compact" && !prefersReducedMotion()) {
        const primedOffsets = primeCompactModeLayerPositions(
          transitionRootRef.current ?? undefined,
          sourceAnchors,
          sourceSize,
        );
        scheduleModeTransitionFrame(transitionVersion, () => startTransition(primedOffsets));
        return;
      }
      startTransition(new Map());
    });
  }, [presentationKey, cancelModeTransition, finishModeTransition, haptic, scheduleModeTransitionFrame]);

  useEffect(() => {
    return () => {
      modeTransitionVersionRef.current += 1;
      cancelModeTransition();
    };
  }, [cancelModeTransition]);

  // Window hover / focus / keyboard activation hooks for PointerForwardingGate.
  const handleMouseOver = useCallback(
    (event: ReactMouseEvent<HTMLFieldSetElement>) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      if (!pointerInsideRef.current) haptic();
      pointerInsideRef.current = true;
      void syncInteractive();
    },
    [haptic, syncInteractive],
  );

  const handleMouseOut = useCallback(
    (event: ReactMouseEvent<HTMLFieldSetElement>) => {
      if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
      if (!pointerInsideRef.current) return;
      pointerInsideRef.current = false;
      void syncInteractive();
    },
    [syncInteractive],
  );

  const handleFocus = useCallback(
    (event: React.FocusEvent<HTMLElement>) => {
      focusInsideRef.current = true;
      if (isTextField(event.target)) {
        keyboardInsideRef.current = true;
        void host.notchInteractive(true, true, viewStateRef.current === "expanded").catch(() => {});
      }
    },
    [host],
  );

  const handleBlur = useCallback(
    (event: React.FocusEvent<HTMLElement>) => {
      const next = event.relatedTarget as HTMLElement | null;
      if (next && event.currentTarget.contains(next)) {
        if (!isTextField(next)) {
          keyboardInsideRef.current = false;
          void syncInteractive();
        }
        return;
      }
      focusInsideRef.current = false;
      keyboardInsideRef.current = false;
      void syncInteractive();
    },
    [syncInteractive],
  );

  const handlePointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      pointerInsideRef.current = true;
      if (isTextField(event.target)) {
        keyboardInsideRef.current = true;
        void host.notchInteractive(true, true, viewStateRef.current === "expanded").catch(() => {});
      }
    },
    [host],
  );

  const handleStateChange = useCallback(
    (next: DynamicIslandViewState, reason: DynamicIslandStateChangeReason) => {
      if (
        next === "compact" &&
        reason === "hover-exit" &&
        (pinnedRef.current || heldRef.current || (keyboardInsideRef.current && isTextField(document.activeElement)))
      ) {
        return;
      }
      if (reason === "pointer" || reason === "keyboard" || reason === "escape") haptic();
      setViewState(next);
      if (next === "compact") {
        setPinned(false);
        focusInsideRef.current = false;
        keyboardInsideRef.current = false;
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        void syncInteractive(false);
        if (!pointerInsideRef.current) applyQueuedMessage();
      } else {
        void syncInteractive(true);
      }
    },
    [applyQueuedMessage, haptic, syncInteractive],
  );

  const openMainApp = useCallback(() => {
    haptic();
    resetNotchInteraction();
    void host.notchOpenApp().catch(() => {});
  }, [haptic, host, resetNotchInteraction]);

  const openLauncherAgent = useCallback(
    (item: IslandRosterAgent) => {
      haptic();
      resetNotchInteraction();
      void host.islandOpen({ server: item.server, link: item.link }).catch(() => {});
    },
    [haptic, host, resetNotchInteraction],
  );

  const stopRemoteRun = useCallback(
    (item: IslandWorkingAgent) => {
      haptic();
      setRemoteWorking((cur) => cur.filter((entry) => entry.runId !== item.runId));
      void host.islandStopRun(item).catch(() => {
        setRemoteWorking((cur) => (cur.some((entry) => entry.runId === item.runId) ? cur : [item, ...cur]));
      });
    },
    [haptic, host],
  );

  const togglePin = useCallback(() => {
    haptic();
    setPinned((cur) => !cur);
  }, [haptic]);

  const displayMode = info?.mode ?? "notch";
  const nw = info?.width ?? 0;
  const nh = info?.height ?? 0;
  const compactWidth =
    info === null
      ? undefined
      : displayMode === "island"
        ? compactLayoutPresentation.mode === "working"
          ? WORKING_ISLAND_WIDTH
          : compactLayoutPresentation.status
            ? islandStatusWidth(compactLayoutPresentation.status)
            : ISLAND_COMPACT.min
        : compactLayoutPresentation.mode === "working"
          ? compactLayoutPresentation.status
            ? Math.max(statusWidth(nw, compactLayoutPresentation.status), nw + WORKING_NOTCH_EARS_WIDTH)
            : nw + WORKING_NOTCH_EARS_WIDTH
          : compactLayoutPresentation.status
            ? statusWidth(nw, compactLayoutPresentation.status)
            : nw + DYNAMIC_ISLAND_COMPACT_EAR_TRACK_WIDTH * 2;

  const isIdle = targetPresentation.mode === "idle";
  const hasLauncher = isIdle && launcherAgents.length > 0;
  const hasStatusBadge = targetPresentation.status !== null;
  const isWidePanel =
    hasLauncher ||
    targetPresentation.mode === "takeover" ||
    targetPresentation.mode === "approval" ||
    targetPresentation.mode === "question" ||
    targetPresentation.mode === "failed" ||
    targetPresentation.mode === "message" ||
    targetPresentation.mode === "paused" ||
    targetPresentation.mode === "done";

  const modeClassName =
    targetPresentation.mode === "message"
      ? "dynamic-island-message-first"
      : `dynamic-island-${targetPresentation.mode}`;

  const islandClasses = [
    "talos-dynamic-island",
    modeClassName,
    hasStatusBadge ? "dynamic-island-status" : undefined,
    isWidePanel ? "dynamic-island-panel-wide" : undefined,
  ]
    .filter(Boolean)
    .join(" ");

  // Calibrate shared-element spatial flight from compact wing avatar/badge into expanded panel positions.
  const sharedMotion = useMemo<DynamicIslandSharedMotion>(() => {
    const compactStatus = compactLayoutPresentation.status;
    if (!compactStatus || compactWidth === undefined) return {};
    const mode = displayMode === "island" ? "island" : "notch";
    const baseW = SHARED_BASE_WIDTH[mode];
    const delta = (baseW - compactWidth) / 2;
    const yDelta = mode === "notch" && nh > 0 ? (nh - 32) / 2 : 0;

    if (compactLayoutPresentation.mode === "working") {
      return {
        trailing: {
          ...STATUS_SHARED_TRAILING[mode],
          x: STATUS_SHARED_TRAILING[mode].x + delta,
          y: STATUS_SHARED_TRAILING[mode].y + yDelta,
        },
      };
    }

    const leadingPreset = IDENTITY_SHARED_LEADING[mode];

    return {
      leading: {
        ...leadingPreset,
        x: leadingPreset.x - delta,
        y: leadingPreset.y + yDelta,
      },
      trailing: {
        ...STATUS_SHARED_TRAILING[mode],
        x: STATUS_SHARED_TRAILING[mode].x + delta,
        y: STATUS_SHARED_TRAILING[mode].y + yDelta,
      },
    };
  }, [compactLayoutPresentation.mode, compactLayoutPresentation.status, compactWidth, displayMode, nh]);

  return (
    <main className="dynamic-island-surface" data-theme="dark" aria-label={t("desktop.notch.label")}>
      {info && (
        <fieldset
          className="dynamic-island-surface-anchor"
          aria-label={t("desktop.notch.label")}
          onMouseOver={handleMouseOver}
          onMouseOut={handleMouseOut}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onPointerDown={(e) => void handlePointerDown(e)}
        >
          <div
            ref={transitionRootRef}
            className="talos-dynamic-island-transition-root"
            data-mode-transitioning={modeTransitioning ? "true" : undefined}
          >
            <DynamicIsland
              label={t("desktop.notch.label")}
              expandLabel={t("desktop.notch.open")}
              collapseLabel={t("desktop.common.close")}
              ariaLive={
                targetPresentation.mode === "approval" || targetPresentation.mode === "takeover" ? "polite" : undefined
              }
              state={viewState}
              displayMode={displayMode}
              notchSize={info}
              usingComputer={targetPresentation.usingComputer}
              extendedHoverArea
              onStateChange={handleStateChange}
              compactWidth={compactWidth}
              compactHeight={nh}
              compactContentFollowsResize={!modeTransitioning}
              hoverBehavior="expand"
              preventHoverCollapse={pinned || held}
              hoverResetKey={hoverResetKey}
              hoverContentMotion={TALOS_COMPACT_HOVER_MOTION}
              onHoverChange={setHovered}
              sharedMotion={sharedMotion}
              className={islandClasses}
              compactLeading={
                <IslandModeSwap
                  slot="compact-leading"
                  mode={renderedPresentation.mode}
                  outgoingMode={outgoingPresentation?.mode}
                  outgoingNode={outgoingPresentation ? <CompactLeading presentation={outgoingPresentation} /> : null}
                >
                  <CompactLeading presentation={renderedPresentation} />
                </IslandModeSwap>
              }
              compactTrailing={
                <IslandModeSwap
                  slot="compact-trailing"
                  mode={renderedPresentation.mode}
                  outgoingMode={outgoingPresentation?.mode}
                  outgoingNode={outgoingPresentation ? <CompactTrailing presentation={outgoingPresentation} /> : null}
                >
                  <CompactTrailing presentation={renderedPresentation} />
                </IslandModeSwap>
              }
              expandedContent={
                <IslandModeSwap
                  slot="expanded"
                  block
                  mode={renderedPresentation.mode}
                  outgoingMode={outgoingPresentation?.mode}
                  outgoingNode={
                    outgoingPresentation ? (
                      <PinFrame pinned={pinned} onTogglePin={togglePin}>
                        <ExpandedContent
                          presentation={outgoingPresentation}
                          homes={homes}
                          launcherAgents={launcherAgents}
                          onHold={setHeld}
                          onAct={haptic}
                          onDoneMessage={dropMessage}
                          onOpenMainApp={openMainApp}
                          onOpenLauncherAgent={openLauncherAgent}
                          onStopRemote={stopRemoteRun}
                        />
                      </PinFrame>
                    ) : null
                  }
                >
                  <PinFrame pinned={pinned} onTogglePin={togglePin}>
                    <ExpandedContent
                      presentation={renderedPresentation}
                      homes={homes}
                      launcherAgents={launcherAgents}
                      onHold={setHeld}
                      onAct={haptic}
                      onDoneMessage={dropMessage}
                      onOpenMainApp={openMainApp}
                      onOpenLauncherAgent={openLauncherAgent}
                      onStopRemote={stopRemoteRun}
                    />
                  </PinFrame>
                </IslandModeSwap>
              }
            />
          </div>
        </fieldset>
      )}
    </main>
  );
}

function IslandModeSwap({
  slot,
  mode,
  outgoingMode,
  outgoingNode,
  block,
  children,
}: {
  slot: IslandModeSwapSlot;
  mode: PresentationMode;
  outgoingMode?: PresentationMode | undefined;
  outgoingNode?: ReactNode;
  block?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={["dynamic-island-mode-swap", block ? "dynamic-island-mode-swap-block" : undefined]
        .filter(Boolean)
        .join(" ")}
      data-island-mode-slot={slot}
    >
      {outgoingMode && outgoingNode && (
        <div
          className="dynamic-island-mode-layer dynamic-island-mode-layer-outgoing"
          data-island-mode-layer="outgoing"
          data-island-mode={outgoingMode}
          aria-hidden="true"
        >
          {outgoingNode}
        </div>
      )}
      <div className="dynamic-island-mode-layer" data-island-mode-layer="incoming" data-island-mode={mode}>
        {children}
      </div>
    </div>
  );
}

function CompactLeading({ presentation }: { presentation: Presentation }) {
  if (presentation.mode === "working") {
    return (
      <span
        className="dynamic-island-surface-leading-anchor dynamic-island-surface-compact-identity"
        data-island-spatial-anchor="center"
      >
        <span className="notch-doug-hop" aria-hidden="true">
          <DougFace size={19} art="head" face="thinking" alive dark />
        </span>
        <span className="notch-doto-brand" data-island-motion-content>
          TALOS
        </span>
      </span>
    );
  }

  if (presentation.mode === "idle" || !presentation.status) {
    return (
      <span className="dynamic-island-surface-leading-anchor" data-island-spatial-anchor="center">
        <DougFace size={20} art="logo" face="idle" alive className="dynamic-island-surface-logo" />
      </span>
    );
  }

  const { faces, name, badge } = presentation.status;
  const primaryFace = faces[0];
  const dougIdentity = badge !== "paused" && isDougIdentity(primaryFace);
  const agentState = badge === "takeover" || badge === "approval" || badge === "question" ? "waiting" : "idle";
  const avatarClasses = [
    "notch-compact-avatar",
    dougIdentity ? "notch-compact-avatar--doug" : undefined,
    attentionMotionClass(badge),
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <span
      className="dynamic-island-surface-leading-anchor dynamic-island-surface-compact-identity"
      data-island-spatial-anchor="center"
    >
      <span className={avatarClasses}>
        {badge === "paused" ? (
          <BrandFace size="xs" />
        ) : dougIdentity ? (
          <DougFace size={19} art="head" face={dougFaceForBadge(badge)} alive dark />
        ) : primaryFace ? (
          <AgentFace
            agent={primaryFace}
            size="xs"
            state={agentState}
            expression={agentExpressionForBadge(badge)}
            staticSvg
          />
        ) : (
          <BrandFace size="xs" />
        )}
      </span>
      {name && (
        <span className="dynamic-island-surface-compact-name" data-island-motion-content>
          {name}
        </span>
      )}
    </span>
  );
}

function CompactTrailing({ presentation }: { presentation: Presentation }) {
  if (presentation.mode === "working") {
    return (
      <span className="notch-doto-working" data-island-spatial-anchor="end" data-island-motion-content>
        <span className="notch-doto-working__dot" aria-hidden="true" />
        <span className="notch-doto-working__text">IS WORKING</span>
      </span>
    );
  }
  if (presentation.mode === "idle" || !presentation.status) {
    return (
      <span
        className="notch-idle-presence"
        data-island-spatial-anchor="end"
        data-island-motion-content
        aria-hidden="true"
      >
        <span className="notch-idle-presence__dot" />
      </span>
    );
  }
  return (
    <CompactStatusBadge
      badge={presentation.status.badge}
      label={presentation.status.label}
      live={isAttentionMode(presentation.mode)}
    />
  );
}

function CompactStatusBadge({
  badge,
  label,
  live = false,
}: {
  badge: CompactStatus["badge"];
  label: string;
  live?: boolean;
}) {
  const icon =
    badge === "working" ? (
      <Icon name="spinner" size={14} className="dynamic-island-surface-status-badge-icon" />
    ) : badge === "message" ? (
      <Icon name="message" size={14} className="dynamic-island-surface-status-badge-icon" />
    ) : badge === "question" ? (
      <Icon name="question" size={14} className="dynamic-island-surface-status-badge-icon" />
    ) : badge === "approval" ? (
      <Icon name="check" size={14} className="dynamic-island-surface-status-badge-icon" />
    ) : badge === "takeover" ? (
      <Icon name="computerMac" size={14} className="dynamic-island-surface-status-badge-icon" />
    ) : badge === "paused" ? (
      <Icon name="pause" size={14} className="dynamic-island-surface-status-badge-icon" />
    ) : badge === "done" ? (
      <Icon name="check" size={14} className="dynamic-island-surface-status-badge-icon" />
    ) : (
      <Icon name="alert" size={14} className="dynamic-island-surface-status-badge-icon" />
    );

  return (
    <span
      className={[
        "dynamic-island-surface-status-badge",
        badgeClassFor(badge),
        live ? "dynamic-island-surface-status-badge--live" : undefined,
      ]
        .filter(Boolean)
        .join(" ")}
      data-island-spatial-anchor="end"
      data-island-motion-content
    >
      {live ? (
        <span className="notch-status-beacon" aria-hidden="true">
          <span className="notch-status-beacon__dot" />
        </span>
      ) : (
        icon
      )}
      <span>{label}</span>
    </span>
  );
}

function badgeClassFor(badge: CompactStatus["badge"]): string {
  if (badge === "working") return "dynamic-island-surface-working-badge";
  if (badge === "message") return "dynamic-island-surface-message-badge";
  if (badge === "question") return "dynamic-island-surface-question-badge";
  if (badge === "approval") return "dynamic-island-surface-approval-badge";
  if (badge === "takeover") return "dynamic-island-surface-takeover-badge";
  if (badge === "paused") return "dynamic-island-surface-paused-badge";
  if (badge === "done") return "dynamic-island-surface-done-badge";
  return "dynamic-island-surface-failed-badge";
}

function PinFrame({
  pinned,
  onTogglePin,
  children,
}: {
  pinned: boolean;
  onTogglePin: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className="notch-pin-shell">
      <div className="notch-pinbar" data-island-motion-content>
        <button
          type="button"
          className="notch-icon-btn"
          data-active={pinned ? "true" : undefined}
          aria-pressed={pinned}
          aria-label={pinned ? t("desktop.notch.unpin") : t("desktop.notch.pin")}
          title={pinned ? t("desktop.notch.unpin") : t("desktop.notch.pin")}
          onClick={onTogglePin}
        >
          <Icon name="pin" size={14} />
        </button>
      </div>
      {children}
    </div>
  );
}

function ExpandedContent({
  presentation,
  homes,
  launcherAgents,
  onHold,
  onAct,
  onDoneMessage,
  onOpenMainApp,
  onOpenLauncherAgent,
  onStopRemote,
}: {
  presentation: Presentation;
  homes: Home[];
  launcherAgents: IslandRosterAgent[];
  onHold: (held: boolean) => void;
  onAct: () => void;
  onDoneMessage: () => void;
  onOpenMainApp: () => void;
  onOpenLauncherAgent: (item: IslandRosterAgent) => void;
  onStopRemote: (item: IslandWorkingAgent) => void;
}) {
  const homeOf = (homeId?: string) => (homeId ? homes.find((h) => h.homeId === homeId) : undefined);

  if (presentation.mode === "takeover" && presentation.state.help.length > 0) {
    return <TakeoverPanel help={presentation.state.help} homeOf={homeOf} onAct={onAct} onOpenMainApp={onOpenMainApp} />;
  }

  if (presentation.message) {
    return (
      <MessagePanel
        home={homes.find((h) => homeServer(h) === presentation.message?.server)}
        message={presentation.message}
        onHold={onHold}
        onAct={onAct}
        onDone={onDoneMessage}
      />
    );
  }

  if (presentation.mode === "working" && presentation.work.length > 0) {
    return (
      <WorkingPanel items={presentation.work} onAct={onAct} onOpenMainApp={onOpenMainApp} onStopRemote={onStopRemote} />
    );
  }

  if (presentation.mode === "paused") {
    return <PausedPanel onAct={onAct} onOpenMainApp={onOpenMainApp} />;
  }

  if (presentation.mode === "done" && presentation.done) {
    return (
      <DonePanel home={homeOf(presentation.done.work.homeId)} done={presentation.done} onOpenApp={onOpenMainApp} />
    );
  }

  if (presentation.mode === "idle" && launcherAgents.length > 0) {
    return <BotLauncherPanel agents={launcherAgents} onPick={onOpenLauncherAgent} onOpenApp={onOpenMainApp} />;
  }

  return null;
}

function BotLauncherPanel({
  agents,
  onPick,
  onOpenApp,
}: {
  agents: IslandRosterAgent[];
  onPick: (item: IslandRosterAgent) => void;
  onOpenApp: () => void;
}) {
  const { t } = useTranslation();
  const railRef = useRef<HTMLDivElement>(null);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ pointerId: number; startX: number; startScrollLeft: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);

  const syncScrollNav = useCallback(() => {
    const rail = railRef.current;
    if (!rail) return;
    setCanPrev(rail.scrollLeft > 4);
    setCanNext(rail.scrollLeft + rail.clientWidth < rail.scrollWidth - 4);
  }, []);

  useEffect(() => {
    void agents.length;
    syncScrollNav();
    const frame = requestAnimationFrame(syncScrollNav);
    const rail = railRef.current;
    const ro = rail && typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncScrollNav) : null;
    if (rail && ro) ro.observe(rail);
    window.addEventListener("resize", syncScrollNav);
    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
      window.removeEventListener("resize", syncScrollNav);
    };
  }, [agents.length, syncScrollNav]);

  const scrollBy = (direction: -1 | 1) => {
    railRef.current?.scrollBy({ left: direction * 240, behavior: "smooth" });
  };

  return (
    <div className="notch-panel notch-launcher" data-island-motion-content>
      <div className="notch-launcher__head">
        <span className="notch-launcher__title">{t("desktop.notch.agents")}</span>
        <button type="button" className="notch-launcher__open" onClick={onOpenApp}>
          <span>{t("desktop.notch.openApp")}</span>
        </button>
      </div>
      <div className="notch-launcher__wrap">
        {canPrev && (
          <button
            type="button"
            className="notch-launcher__nav notch-launcher__nav--prev"
            aria-label="<"
            onClick={() => scrollBy(-1)}
          >
            <Icon name="chevronRight" size={14} style={{ transform: "rotate(180deg)" }} />
          </button>
        )}
        <div
          ref={railRef}
          className="notch-launcher__rail"
          data-dragging={dragging ? "true" : undefined}
          onScroll={syncScrollNav}
          onWheel={(e) => {
            const rail = railRef.current;
            if (!rail || rail.scrollWidth <= rail.clientWidth) return;
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
              e.preventDefault();
              rail.scrollLeft += e.deltaY;
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || !railRef.current) return;
            dragRef.current = {
              pointerId: e.pointerId,
              startX: e.clientX,
              startScrollLeft: railRef.current.scrollLeft,
              moved: false,
            };
          }}
          onPointerMove={(e) => {
            const drag = dragRef.current;
            const rail = railRef.current;
            if (!drag || !rail || drag.pointerId !== e.pointerId) return;
            const dx = e.clientX - drag.startX;
            if (!drag.moved && Math.abs(dx) > 6) {
              drag.moved = true;
              setDragging(true);
              rail.setPointerCapture?.(e.pointerId);
            }
            if (drag.moved) {
              rail.scrollLeft = drag.startScrollLeft - dx;
            }
          }}
          onPointerUp={(e) => {
            const drag = dragRef.current;
            const rail = railRef.current;
            if (!drag || drag.pointerId !== e.pointerId) return;
            dragRef.current = null;
            setDragging(false);
            if (rail?.hasPointerCapture?.(e.pointerId)) {
              rail.releasePointerCapture(e.pointerId);
            }
            if (drag.moved) {
              suppressClickRef.current = true;
              setTimeout(() => {
                suppressClickRef.current = false;
              }, 0);
            }
          }}
          onPointerCancel={(e) => {
            const drag = dragRef.current;
            const rail = railRef.current;
            if (!drag || drag.pointerId !== e.pointerId) return;
            dragRef.current = null;
            setDragging(false);
            if (rail?.hasPointerCapture?.(e.pointerId)) {
              rail.releasePointerCapture(e.pointerId);
            }
          }}
        >
          {agents.map((item) => {
            const agentFace: AgentIdentity = {
              id: item.agent.id,
              name: item.agent.name,
              ...(item.agent.look !== undefined ? { look: item.agent.look as ControlAgent["look"] } : {}),
            };
            const doug = isDougIdentity(agentFace);
            return (
              <button
                key={`${item.server}:${item.orgId}:${item.agent.id}`}
                type="button"
                className="notch-launcher__card"
                title={item.agent.name}
                onClick={() => {
                  if (suppressClickRef.current) return;
                  onPick(item);
                }}
              >
                <span className="notch-launcher__avatar" aria-hidden="true">
                  {doug ? (
                    <DougFace size={34} art="head" face="idle" alive dark />
                  ) : (
                    <AgentFace agent={agentFace} size="md" staticSvg />
                  )}
                </span>
                <span className="notch-launcher__name">{item.agent.name}</span>
              </button>
            );
          })}
        </div>
        {canNext && (
          <button
            type="button"
            className="notch-launcher__nav notch-launcher__nav--next"
            aria-label=">"
            onClick={() => scrollBy(1)}
          >
            <Icon name="chevronRight" size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

function WorkingPanel({
  items,
  onAct,
  onOpenMainApp,
  onStopRemote,
}: {
  items: MergedWorkItem[];
  onAct: () => void;
  onOpenMainApp: () => void;
  onStopRemote: (item: IslandWorkingAgent) => void;
}) {
  const { t } = useTranslation();
  const host = useHost();
  const store = useStore();

  return (
    <div className="notch-panel">
      <div className="notch-work-list">
        {items.map((item) => {
          const canStop = Boolean(item.remote || (item.macDesktop && item.local));
          return (
            <div key={item.key} className="notch-work-row">
              <button
                type="button"
                className="notch-work-main"
                onClick={() => {
                  onAct();
                  if (item.remote) {
                    void host.islandOpen(item.remote).catch(() => {});
                  } else {
                    onOpenMainApp();
                  }
                }}
              >
                <span className="notch-work-avatar" data-island-motion-content aria-hidden="true">
                  <AgentFace agent={item.agent} size="sm" state="thinking" staticSvg />
                </span>
                <span className="notch-work-copy" data-island-motion-content>
                  <strong>{item.agent.name}</strong>
                  {item.task && <small>{item.task}</small>}
                </span>
              </button>
              {canStop && (
                <button
                  type="button"
                  className="notch-work-stop"
                  data-island-motion-content
                  aria-label={t("desktop.notch.stop")}
                  title={t("desktop.notch.stop")}
                  onClick={() => {
                    if (item.remote) {
                      onStopRemote(item.remote);
                      return;
                    }
                    if (item.local?.macDesktop) {
                      onAct();
                      void store.request(item.local.homeId, { type: "desktop.stop" }).catch(() => {});
                    }
                  }}
                >
                  <Icon name="stop" size={14} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TakeoverPanel({
  help,
  homeOf,
  onAct,
  onOpenMainApp,
}: {
  help: NotchHelp[];
  homeOf: (homeId: string) => Home | undefined;
  onAct: () => void;
  onOpenMainApp: () => void;
}) {
  const { t } = useTranslation();
  const host = useHost();
  const store = useStore();
  const primary = help[0];
  if (!primary) return null;

  const home = homeOf(primary.homeId);
  const agent = agentOf(home, { id: primary.agentId, name: t("desktop.notch.someAgent") });
  const titleParts = splitAgentTitle(t("desktop.notch.needs", { agent: "\u0000" }));
  const server = home ? homeServer(home) : undefined;

  const openHelp = () => {
    onAct();
    if (server) void host.openExternal(siteLink(server, primary.link, server)).catch(() => {});
    else onOpenMainApp();
  };

  return (
    <div className="notch-panel">
      <DynamicIslandIdentity
        title={titleParts.before ? `${titleParts.before} ${agent.name}` : agent.name}
        status={titleParts.after || undefined}
        description={primary.request || primary.host || t("desktop.notch.inBrowser", { agent: agent.name })}
        trailing={<CompactStatusBadge badge="takeover" label={t("desktop.notch.badge.takeover")} />}
      />
      <div className="notch-actions" data-island-motion-content>
        <button
          type="button"
          className="notch-btn notch-btn--danger"
          onClick={() => {
            onAct();
            void store.request(primary.homeId, { type: "desktop.stop" }).catch(() => {});
          }}
        >
          <Icon name="stop" size={14} />
          <span>{t("desktop.notch.stop")}</span>
        </button>
        <button type="button" className="notch-btn notch-btn--primary" onClick={openHelp}>
          <span>{t("desktop.notch.open")}</span>
          <Icon name="external" size={14} />
        </button>
      </div>
    </div>
  );
}

function PausedPanel({ onAct, onOpenMainApp }: { onAct: () => void; onOpenMainApp: () => void }) {
  const { t } = useTranslation();
  const store = useStore();
  const [pending, run] = usePending<"resume">();
  const title = t("desktop.notch.pausedTitle", { device: "Mac" });

  return (
    <div className="notch-panel">
      <DynamicIslandIdentity
        title={title}
        description={t("desktop.notch.pausedBody")}
        trailing={<CompactStatusBadge badge="paused" label={t("desktop.status.paused")} />}
      />
      <div className="notch-actions" data-island-motion-content>
        <button type="button" className="notch-btn" onClick={onOpenMainApp}>
          <span>{t("desktop.notch.openApp")}</span>
        </button>
        <button
          type="button"
          className="notch-btn notch-btn--primary"
          disabled={pending === "resume"}
          onClick={() => {
            onAct();
            void run("resume", () => store.requestAll({ type: "resume" }).catch(() => {}));
          }}
        >
          <Icon name="play" size={14} />
          <span>{t("desktop.notch.resume")}</span>
        </button>
      </div>
    </div>
  );
}

function DonePanel({ home, done, onOpenApp }: { home: Home | undefined; done: DoneWork; onOpenApp: () => void }) {
  const { t, i18n } = useTranslation();
  const agent = agentOf(home, done.work.agent ?? { id: "", name: t("desktop.notch.someAgent") });
  const what = saidText(t, done.work, (iso) => clock(iso, i18n.language, new Date())) || done.work.summary;
  const titleParts = splitAgentTitle(t("desktop.notch.done", { agent: "\u0000" }));

  return (
    <div className="notch-panel">
      <DynamicIslandIdentity
        title={titleParts.before ? `${titleParts.before} ${agent.name}` : agent.name}
        status={titleParts.after || undefined}
        description={what || undefined}
        trailing={<CompactStatusBadge badge="done" label={t("desktop.notch.badge.working")} />}
      />
      <div className="notch-actions" data-island-motion-content>
        <button type="button" className="notch-btn notch-btn--primary" onClick={onOpenApp}>
          <span>{t("desktop.notch.openApp")}</span>
        </button>
      </div>
    </div>
  );
}

function MessagePanel({
  home,
  message,
  onHold,
  onAct,
  onDone,
}: {
  home: Home | undefined;
  message: IslandMessage;
  onHold: (held: boolean) => void;
  onAct: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const host = useHost();
  const [text, setText] = useState("");
  const [inputFocused, setInputFocused] = useState(false);
  const [sending, setSending] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const [deciding, setDeciding] = useState<
    "idle" | "approving" | "refusing" | "approved" | "refused" | "skipped" | "failed"
  >("idle");

  const someone = { id: "", name: t("desktop.notch.someAgent") };
  const known = message.agent?.name ? message.agent : null;
  const agent = known ? { ...agentOf(home, known), ...(known.look ? { look: known.look } : {}) } : someone;
  const titleKey = {
    message: "desktop.notch.replied",
    question: "desktop.notch.asked",
    approval: "desktop.notch.approval",
    failed: "desktop.notch.failed",
  }[message.mode];
  const titleParts = splitAgentTitle(t(titleKey, { agent: "\u0000" }));
  const when = message.at ? since(message.at, t) : "";
  const canReply = message.mode === "message" && Boolean(message.channelId);
  const questionId = message.mode === "question" ? message.question?.id : undefined;
  const suggestions = message.mode === "question" ? (message.question?.suggestions ?? []) : [];
  const decidable = message.mode === "approval" && message.approval?.routine === true;
  const busy = deciding === "approving" || deciding === "refusing";
  const said = message.approval?.title || message.text;

  useEffect(
    () => onHold(inputFocused || text.trim().length > 0 || sending === "sending" || busy),
    [inputFocused, text, sending, busy, onHold],
  );

  const open = () => {
    onAct();
    void host.islandOpen(message).catch(() => {});
    onDone();
  };

  const sendMessageReply = (e: FormEvent) => {
    e.preventDefault();
    const words = text.trim();
    if (!words || sending === "sending") return;
    onAct();
    setSending("sending");
    const op = questionId ? host.islandAnswer(message, questionId, words, false) : host.islandReply(message, words);
    op.then(() => {
      setText("");
      setSending("sent");
      setTimeout(onDone, SENT_MS);
    }).catch(() => setSending("failed"));
  };

  const pickChoice = (choice: string) => {
    if (!questionId || sending === "sending" || sending === "sent") return;
    onAct();
    setSending("sending");
    host
      .islandAnswer(message, questionId, choice, true)
      .then(() => {
        setSending("sent");
        setTimeout(onDone, SENT_MS);
      })
      .catch(() => setSending("failed"));
  };

  const decide = (approve: boolean) => {
    const id = message.approval?.id;
    if (!id || busy) return;
    onAct();
    setDeciding(approve ? "approving" : "refusing");
    host
      .islandDecide(message, id, approve)
      .then((result) => {
        if (result === "skipped") {
          setDeciding("skipped");
          return;
        }
        setDeciding(approve ? "approved" : "refused");
        setTimeout(onDone, SENT_MS);
      })
      .catch(() => setDeciding("failed"));
  };

  return (
    <div className="notch-panel">
      <DynamicIslandIdentity
        title={titleParts.before ? `${titleParts.before} ${agent.name}` : agent.name}
        status={titleParts.after || undefined}
        description={said || undefined}
        trailing={when ? <time dateTime={message.at}>{when}</time> : undefined}
      />

      {suggestions.length > 0 && questionId && sending !== "sent" && (
        <ul className="notch-question-options" data-island-motion-content>
          {suggestions.slice(0, 4).map((choice, idx) => (
            <li key={choice}>
              <button
                type="button"
                className="notch-question-option"
                disabled={sending === "sending"}
                onClick={() => pickChoice(choice)}
              >
                <span className="notch-question-index">{idx + 1}</span>
                <span className="notch-question-label">{choice}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {(canReply || Boolean(questionId)) && (
        <form className="notch-reply-pill" data-island-motion-content onSubmit={sendMessageReply}>
          <input
            className="notch-reply-input"
            value={text}
            maxLength={4000}
            placeholder={t("desktop.notch.replyTo", { agent: agent.name })}
            aria-label={t("desktop.notch.replyTo", { agent: agent.name })}
            disabled={sending === "sending" || sending === "sent"}
            onFocus={() => setInputFocused(true)}
            onBlur={() => setInputFocused(false)}
            onChange={(e) => {
              setText(e.target.value);
              if (sending === "failed") setSending("idle");
            }}
          />
          <button
            type="submit"
            className="notch-reply-send"
            aria-label={t("desktop.notch.send")}
            disabled={!text.trim() || sending === "sending" || sending === "sent"}
          >
            <Icon name={sending === "sent" ? "check" : "arrowUp"} size={14} />
          </button>
        </form>
      )}

      <div className="notch-actions" data-island-motion-content>
        {sending === "failed" ? (
          <p className="notch-action-error">{t("desktop.notch.sendFailed")}</p>
        ) : sending === "sent" ? (
          <span className="notch-actions-meta notch-actions-meta--ok">{t("desktop.notch.sent")}</span>
        ) : deciding === "failed" ? (
          <p className="notch-action-error">{t("desktop.notch.decideFailed")}</p>
        ) : deciding === "approved" || deciding === "refused" ? (
          <span className="notch-actions-meta notch-actions-meta--ok">
            {t(deciding === "approved" ? "desktop.notch.approved" : "desktop.notch.refused")}
          </span>
        ) : deciding === "skipped" ? (
          <span className="notch-actions-meta">{t("desktop.notch.seeInChat")}</span>
        ) : message.mode === "message" ? (
          message.unread > 0 && (
            <span className="notch-actions-meta">{t("desktop.notch.unread", { count: message.unread })}</span>
          )
        ) : (
          message.unread > 1 && (
            <span className="notch-actions-meta">{t("desktop.notch.unread", { count: message.unread })}</span>
          )
        )}

        {decidable && deciding !== "approved" && deciding !== "refused" && deciding !== "skipped" ? (
          <>
            <button type="button" className="notch-btn" onClick={open}>
              {t("desktop.notch.openChat")}
            </button>
            <button type="button" className="notch-btn" disabled={busy} onClick={() => decide(false)}>
              {t("desktop.notch.refuse")}
            </button>
            <button type="button" className="notch-btn notch-btn--approve" disabled={busy} onClick={() => decide(true)}>
              <Icon name="check" size={14} />
              <span>{t("desktop.notch.approve")}</span>
            </button>
          </>
        ) : (
          <>
            <button type="button" className="notch-btn" onClick={open}>
              {t("desktop.notch.openChat")}
            </button>
            <button
              type="button"
              className="notch-btn"
              onClick={() => {
                onAct();
                onDone();
              }}
            >
              {t("desktop.notch.dismiss")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function buildPresentation(
  homes: readonly Home[],
  state: NotchState,
  work: MergedWorkItem[],
  message: IslandMessage | null,
  done: DoneWork | null,
  t: (key: string, opts?: Record<string, unknown>) => string,
): Presentation {
  const someone: AgentIdentity = { id: "", name: t("desktop.notch.someAgent") };
  const byHomeId = new Map(homes.map((h) => [h.homeId, h]));
  const usingComputer = state.work.some((w) => w.use === "computer" || w.macDesktop);

  if (state.help.length > 0) {
    const first = state.help[0] as NotchHelp;
    const who = agentOf(byHomeId.get(first.homeId), { id: first.agentId, name: someone.name });
    return {
      mode: "takeover",
      status: {
        faces: [who],
        name: who.name,
        badge: "takeover",
        label: t("desktop.notch.badge.takeover"),
      },
      message: null,
      done: null,
      state,
      work,
      usingComputer,
    };
  }

  if (message) {
    const home = homes.find((h) => homeServer(h) === message.server);
    const who = message.agent?.name
      ? { ...agentOf(home, message.agent), ...(message.agent.look ? { look: message.agent.look } : {}) }
      : someone;
    return {
      mode: message.mode,
      status: {
        faces: [who],
        name: who.name,
        badge: message.mode,
        label: t(`desktop.notch.badge.${message.mode}`),
      },
      message,
      done: null,
      state,
      work,
      usingComputer,
    };
  }

  if (work.length > 0) {
    const faces = work.slice(0, MAX_DISPLAY_WORKING).map((item) => item.agent);
    return {
      mode: "working",
      status: {
        faces,
        name: faces.length === 1 ? (faces[0]?.name ?? null) : null,
        badge: "working",
        label: t("desktop.notch.badge.working"),
      },
      message: null,
      done: null,
      state,
      work,
      usingComputer,
    };
  }

  if (state.kind === "paused") {
    return {
      mode: "paused",
      status: {
        faces: [],
        name: "TALOS",
        badge: "paused",
        label: t("desktop.status.paused"),
      },
      message: null,
      done: null,
      state,
      work,
      usingComputer: false,
    };
  }

  if (done) {
    const who = agentOf(byHomeId.get(done.work.homeId), done.work.agent ?? someone);
    return {
      mode: "done",
      status: {
        faces: [who],
        name: who.name,
        badge: "done",
        label: t("desktop.notch.badge.working"),
      },
      message: null,
      done,
      state,
      work,
      usingComputer: false,
    };
  }

  return {
    mode: "idle",
    status: null,
    message: null,
    done: null,
    state,
    work,
    usingComputer: false,
  };
}

function isCriticalMessage(message: IslandMessage | null): boolean {
  return message?.mode === "approval" || message?.mode === "question";
}

function sameCompactLayout(a: Presentation, b: Presentation): boolean {
  if (a.mode !== b.mode) return false;
  if (!a.status && !b.status) return true;
  if (!a.status || !b.status) return false;
  if (a.status.badge !== b.status.badge || a.status.label !== b.status.label || a.status.name !== b.status.name) {
    return false;
  }
  return a.status.faces.map((f) => f.id).join(",") === b.status.faces.map((f) => f.id).join(",");
}

function splitAgentTitle(template: string): { before: string; after: string } {
  const [before = "", after = ""] = template.split("\u0000");
  return { before: before.trim(), after: after.trim() };
}

function sameNotch(a: NotchInfo | null, b: NotchInfo | null): boolean {
  return a?.width === b?.width && a?.height === b?.height && a?.mode === b?.mode;
}

function isTextField(target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}

let measurer: CanvasRenderingContext2D | null | undefined;
function textWidth(text: string): number {
  if (measurer === undefined) {
    measurer = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    if (measurer) measurer.font = `600 13px ${getComputedStyle(document.body).fontFamily || "system-ui"}`;
  }
  return measurer ? measurer.measureText(text).width : text.length * 7.5;
}

function islandStatusWidth(status: Pick<CompactStatus, "faces" | "name" | "label">): number {
  const lead = status.name
    ? COMPACT.avatar + COMPACT.gap + Math.min(COMPACT.nameMax, Math.ceil(textWidth(status.name)))
    : COMPACT.avatar + Math.max(0, status.faces.length - 1) * (COMPACT.avatar - COMPACT.overlap);
  const badge = Math.ceil(textWidth(status.label) + COMPACT.badgeChrome);
  return Math.min(Math.max(lead + badge + ISLAND_COMPACT.inlinePad + 16, ISLAND_COMPACT.min), ISLAND_COMPACT.max);
}

/** The closed island's width for a status around this MacBook's hardware notch. */
export function statusWidth(
  notch: number,
  status: Pick<CompactStatus, "faces" | "name" | "label">,
  measure: (text: string) => number = textWidth,
): number {
  const lead = status.name
    ? COMPACT.avatar + COMPACT.gap + Math.min(COMPACT.nameMax, Math.ceil(measure(status.name)))
    : COMPACT.avatar + Math.max(0, status.faces.length - 1) * (COMPACT.avatar - COMPACT.overlap);
  const badge = Math.ceil(measure(status.label) + COMPACT.badgeChrome);
  const content = notch + 2 * Math.max(COMPACT.edge + lead, COMPACT.edge + badge);
  const shift = notch - COMPACT.notch;
  return Math.min(Math.max(content, COMPACT.min + shift), COMPACT.max + shift);
}
