/**
 * The notch window (`Notch.tsx`): mounts the Dynamic Island engine (`src/notch/DynamicIsland.tsx`)
 * over the MacBook's camera housing via Electron's non-activating `type: "panel"` window with dark
 * obsidian glass and Bento cards.
 *
 * Behavior:
 * - While idle, folds invisibly inside the physical notch (`idleFoldedIntoNotch`), peeking on initial
 *   hover and expanding smoothly into the Bento panel (~240 ms) without stealing focus.
 * - Retracts on mouse leave (~220 ms) unless the user pins it open, holds focus in a reply input,
 *   or collapses it manually via the header chevron or Escape.
 * - Clicking the Reply input enables keyboard focus only while typing and returns focus when leaving.
 */
import "../notch/dynamic-island.css";
import type { ControlAgent } from "@talos/adapters/runner-control";
import { Button, DougLogoImage, Icon } from "@talos/ui";
import {
  type FormEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { useHost, useSnapshot, useStore } from "../app";
import { saidText } from "../control/activity";
import { siteLink } from "../control/browser";
import {
  finishedOf,
  type NotchHelp,
  type NotchState,
  type NotchWork,
  notchStateOf,
  oldestStart,
} from "../control/notch";
import { homeServer } from "../control/server";
import { type Home, pairedHomes } from "../control/store";
import { agentOf, usePending } from "../hooks";
import type { IslandMessage, NotchInfo } from "../host/types";
import {
  DYNAMIC_ISLAND_COMPACT_EAR_TRACK_WIDTH,
  DynamicIsland,
  type DynamicIslandStateChangeReason,
  type DynamicIslandViewState,
} from "../notch/DynamicIsland";
import { type IdleGreetingMotionName, playIdleGreetingMotion } from "../notch/idle-greeting-motion";
import {
  animateModeLayers,
  type CapturedModeLayerState,
  captureModeLayerStates,
  clearPrimedModeLayerPositions,
  type IslandModeSwapSlot,
  type ModeSwapPoint,
  type ModeSwapSize,
  modeSourceAnchors,
  modeSwapElementSize,
  primeCompactModeLayerPositions,
  restoreModeTransitionFocus,
  waitForAnimations,
} from "../notch/mode-motion";
import { prefersReducedMotion } from "../notch/spring-motion";
import { AgentFace, BrandFace, Spinner } from "../ui/bits";
import { useToast } from "../ui/Toast";
import { clock, elapsedClock, since } from "../ui/time";

/**
 * The lab island's closed status geometry: a 20 px face and the agent's name on the left,
 * a colored badge on the right, 12 px from each edge; as wide as its sides need, from 360 to 412 px
 * around a 192 px notch, shifted by as much as this Mac's notch differs (`compactStatusGeometry` in the lab).
 */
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
};

/** Finished-run peek stays visible for 5 seconds when becoming idle. */
const DONE_MS = 5_000;
/** Expanded notification panels auto-collapse back to compact badge after 12s if idle and unhovered. */
const MESSAGE_MS = 12_000;
/** Confirmation note duration after replying or approving inline. */
const SENT_MS = 1_200;
/** Idle greeting emojis rotate every 8 seconds while hovered. */
const IDLE_GREETING_INTERVAL = 8_000;

const IDLE_GREETING_EMOJIS = ["👋", "😊", "🙌", "✨"] as const;
type IdleGreetingEmoji = (typeof IDLE_GREETING_EMOJIS)[number];
const IDLE_GREETING_NAMES: Record<IdleGreetingEmoji, IdleGreetingMotionName> = {
  "👋": "wave",
  "😊": "smile",
  "🙌": "cheer",
  "✨": "sparkles",
};
const IDLE_GREETING_BACKS: Record<IdleGreetingEmoji, string | undefined> = {
  "👋": "🫶",
  "😊": "😄",
  "🙌": "👏",
  "✨": undefined,
};
const SPARKLE_STAR_CLASSES = [
  "dynamic-island-surface-idle-greeting-sparkle dynamic-island-surface-idle-greeting-sparkle-large",
  "dynamic-island-surface-idle-greeting-sparkle dynamic-island-surface-idle-greeting-sparkle-upper",
  "dynamic-island-surface-idle-greeting-sparkle dynamic-island-surface-idle-greeting-sparkle-lower",
] as const;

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
  usingComputer: boolean;
}

export function Notch() {
  const { t } = useTranslation();
  const host = useHost();
  const snap = useSnapshot();
  const homes = pairedHomes(snap);
  const [now, setNow] = useState(() => Date.now());
  const state = notchStateOf(homes, now);
  const [info, setInfo] = useState<NotchInfo | null>(null);
  const [viewState, setViewState] = useState<DynamicIslandViewState>("compact");
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [viewOverride, setViewOverride] = useState<"auto" | "tasks">("auto");
  const [done, setDone] = useState<DoneWork | null>(null);
  const [message, setMessage] = useState<IslandMessage | null>(null);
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

  // Refresh notch geometry on mount, macOS screen parameter changes, and visibility changes instead of polling.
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

  // Keep native BrowserWindow expanded height in sync with layout state even when pointer leaves an open panel.
  useEffect(() => {
    void syncInteractive(viewState === "expanded");
  }, [syncInteractive, viewState]);

  const applyQueuedMessage = useCallback(() => {
    const queued = queuedMessageRef.current;
    if (queued === undefined) return;
    queuedMessageRef.current = undefined;
    setMessage(queued);
  }, []);

  // Incoming notification message: only queue while the person is typing or inspecting an open critical request/held reply.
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

  const activeMessageId = message?.id;
  const [prevMessageId, setPrevMessageId] = useState(activeMessageId);
  if (activeMessageId !== prevMessageId) {
    setPrevMessageId(activeMessageId);
    setViewOverride("auto");
  }

  useEffect(() => {
    if (state.work.length === 0) setViewOverride("auto");
  }, [state.work.length]);

  // If a message was read elsewhere (main chat, mobile, inbox), drop it immediately.
  useEffect(() => {
    if (!activeMessageId) return;
    return host.onIslandRead((readId) => {
      if (queuedMessageRef.current && queuedMessageRef.current.id === readId) {
        queuedMessageRef.current = undefined;
      }
      if (readId !== activeMessageId) return;
      setMessage(null);
      setHeld(false);
      setPinned(false);
      setViewOverride("auto");
      focusInsideRef.current = false;
      keyboardInsideRef.current = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      setViewState("compact");
      void syncInteractive(false);
      applyQueuedMessage();
    });
  }, [activeMessageId, applyQueuedMessage, host, syncInteractive]);

  const dropMessage = useCallback(() => {
    setMessage(null);
    setHeld(false);
    setPinned(false);
    setViewOverride("auto");
    focusInsideRef.current = false;
    keyboardInsideRef.current = false;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setViewState("compact");
    void syncInteractive(false);
    applyQueuedMessage();
  }, [applyQueuedMessage, syncInteractive]);

  // Auto-collapse any unpinned, unhovered expanded panel after 12s when user isn't typing/holding.
  useEffect(() => {
    if (viewState !== "expanded" || pinned || held || hovered) return;
    const timer = setTimeout(() => {
      if (keyboardInsideRef.current && isTextField(document.activeElement)) return;
      focusInsideRef.current = false;
      keyboardInsideRef.current = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      setViewOverride("auto");
      setViewState("compact");
      void syncInteractive(false);
      applyQueuedMessage();
    }, MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [applyQueuedMessage, held, hovered, pinned, syncInteractive, viewState]);

  // Track finished runs to display the 5s "Done" peek when all work completes.
  const workKeys = state.work.map((w) => w.key).join("|");
  const lastWorkRef = useRef<NotchWork[] | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: evaluate completions when active work set changes
  useEffect(() => {
    const before = lastWorkRef.current;
    lastWorkRef.current = state.work;
    if (before === null) return;
    const ended = finishedOf(before, state.work, Date.now());
    if (ended && state.kind === "idle") {
      setDone(ended);
      if (peekTimerRef.current) clearTimeout(peekTimerRef.current);
      peekTimerRef.current = setTimeout(() => setDone(null), DONE_MS);
    } else if (state.work.length > 0) {
      if (peekTimerRef.current) clearTimeout(peekTimerRef.current);
      peekTimerRef.current = null;
      setDone(null);
    }
  }, [workKeys]);

  useEffect(
    () => () => {
      if (peekTimerRef.current) clearTimeout(peekTimerRef.current);
    },
    [],
  );

  // Derive target presentation strictly by lab priority order.
  const targetPresentation = buildPresentation(homes, state, message, done, t);

  // Collapse unhovered, unpinned expanded panel if idle arrives without an active message or done state.
  useEffect(() => {
    if (viewState === "expanded" && targetPresentation.mode === "idle" && !hovered && !pinned && !held) {
      focusInsideRef.current = false;
      keyboardInsideRef.current = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      setViewOverride("auto");
      setViewState("compact");
      void syncInteractive(false);
    }
  }, [held, hovered, pinned, syncInteractive, targetPresentation.mode, viewState]);

  // Tick 1s timer while a live mode or expanded panel is shown (zero work when compact and idle).
  useEffect(() => {
    if (targetPresentation.mode === "idle" && viewState !== "expanded") return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [targetPresentation.mode, viewState]);

  // Reset interaction on window blur; keep panel open when pinned while letting outside clicks pass through.
  useEffect(() => {
    const close = () => {
      pointerInsideRef.current = false;
      focusInsideRef.current = false;
      keyboardInsideRef.current = false;
      setHovered(false);
      if (pinnedRef.current && viewStateRef.current === "expanded") {
        void host.notchInteractive(false, false, true).catch(() => {});
        return;
      }
      setHeld(false);
      setPinned(false);
      setViewOverride("auto");
      setViewState("compact");
      void host.notchInteractive(false, false, false).catch(() => {});
      applyQueuedMessage();
    };
    window.addEventListener("blur", close);
    return () => window.removeEventListener("blur", close);
  }, [applyQueuedMessage, host]);

  // Synchronized mode-swap animation controller (`apps/desktop/src/notch/mode-motion.ts`).
  const transitionRootRef = useRef<HTMLDivElement>(null);
  const [compactLayoutPresentation, setCompactLayoutPresentation] = useState<Presentation>(targetPresentation);
  const compactLayoutPresentationRef = useRef(compactLayoutPresentation);
  compactLayoutPresentationRef.current = compactLayoutPresentation;
  const [outgoingPresentation, setOutgoingPresentation] = useState<Presentation | undefined>(undefined);
  const [modeTransitioning, setModeTransitioning] = useState(false);
  const modeTransitioningRef = useRef(false);
  modeTransitioningRef.current = modeTransitioning;
  const lastModeRef = useRef<PresentationMode>(targetPresentation.mode);
  const lastSnapshotRef = useRef<Presentation>(targetPresentation);
  const modeVersionRef = useRef(0);
  const modeFrameRef = useRef<number | undefined>(undefined);
  const modeAnimationsRef = useRef<Animation[]>([]);

  const cancelModeTransition = useCallback(() => {
    if (modeFrameRef.current !== undefined) cancelAnimationFrame(modeFrameRef.current);
    modeFrameRef.current = undefined;
    for (const animation of modeAnimationsRef.current) animation.cancel();
    modeAnimationsRef.current = [];
    clearPrimedModeLayerPositions(transitionRootRef.current ?? undefined);
    modeTransitioningRef.current = false;
  }, []);

  useEffect(() => cancelModeTransition, [cancelModeTransition]);

  const startTransition = useCallback(
    (
      version: number,
      capturedLayers: Map<string, CapturedModeLayerState>,
      sourceAnchors: Map<IslandModeSwapSlot, ModeSwapPoint>,
      sourceSize: ModeSwapSize | undefined,
      primedOffsets: ReadonlyMap<HTMLElement, ModeSwapPoint>,
    ) => {
      if (version !== modeVersionRef.current) return;
      const transitionRoot = transitionRootRef.current ?? undefined;
      const animations = animateModeLayers(
        transitionRoot,
        capturedLayers,
        sourceAnchors,
        sourceSize,
        primedOffsets,
        prefersReducedMotion(),
      );
      clearPrimedModeLayerPositions(transitionRoot);
      modeAnimationsRef.current = animations;
      void waitForAnimations(animations).then(() => {
        if (version !== modeVersionRef.current) return;
        const completedAnimations = modeAnimationsRef.current;
        modeAnimationsRef.current = [];
        if (transitionRootRef.current) {
          for (const el of transitionRootRef.current.querySelectorAll<HTMLElement>(
            ".dynamic-island-mode-layer, [data-island-motion-content]",
          )) {
            el.style.removeProperty("opacity");
            el.style.removeProperty("filter");
            el.style.removeProperty("transform");
          }
        }
        modeTransitioningRef.current = false;
        setOutgoingPresentation(undefined);
        setModeTransitioning(false);
        queueMicrotask(() => {
          for (const animation of completedAnimations) animation.cancel();
        });
      });
    },
    [],
  );

  // Sync compact layout width when idle/untransitioning within the same mode.
  useEffect(() => {
    if (
      viewState === "compact" &&
      !modeTransitioning &&
      !sameCompactLayout(compactLayoutPresentation, targetPresentation)
    ) {
      setCompactLayoutPresentation(targetPresentation);
    }
  }, [compactLayoutPresentation, modeTransitioning, targetPresentation, viewState]);

  useLayoutEffect(() => {
    const previousMode = lastModeRef.current;
    const nextMode = targetPresentation.mode;
    if (nextMode === previousMode) {
      lastSnapshotRef.current = targetPresentation;
      if (
        !modeTransitioningRef.current &&
        viewStateRef.current === "compact" &&
        !sameCompactLayout(compactLayoutPresentationRef.current, targetPresentation)
      ) {
        setCompactLayoutPresentation(targetPresentation);
      }
      return;
    }

    const root = transitionRootRef.current ?? undefined;
    const capturedLayers: Map<string, CapturedModeLayerState> = captureModeLayerStates(root);
    const sourceAnchors: Map<IslandModeSwapSlot, ModeSwapPoint> = modeSourceAnchors(capturedLayers, previousMode);
    const sourceSize: ModeSwapSize | undefined = modeSwapElementSize(
      root?.querySelector<HTMLElement>(".dynamic-island-shell"),
    );
    restoreModeTransitionFocus(root);
    cancelModeTransition();

    const version = ++modeVersionRef.current;
    const previousSnapshot = lastSnapshotRef.current;
    lastModeRef.current = nextMode;
    lastSnapshotRef.current = targetPresentation;
    modeTransitioningRef.current = true;
    setOutgoingPresentation(previousSnapshot);
    setModeTransitioning(true);

    modeFrameRef.current = requestAnimationFrame(() => {
      modeFrameRef.current = undefined;
      if (version !== modeVersionRef.current) return;
      flushSync(() => {
        setCompactLayoutPresentation(targetPresentation);
      });
      if (version !== modeVersionRef.current) return;
      if (viewStateRef.current === "compact") {
        const primedOffsets = primeCompactModeLayerPositions(
          transitionRootRef.current ?? undefined,
          sourceAnchors,
          sourceSize,
        );
        modeFrameRef.current = requestAnimationFrame(() => {
          modeFrameRef.current = undefined;
          startTransition(version, capturedLayers, sourceAnchors, sourceSize, primedOffsets);
        });
        return;
      }
      startTransition(version, capturedLayers, sourceAnchors, sourceSize, new Map());
    });
  }, [cancelModeTransition, startTransition, targetPresentation]);

  // Pointer/focus/keyboard handlers for the non-activating NSPanel bounds.
  const handleMouseOver = (event: ReactMouseEvent<HTMLFieldSetElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    if (!pointerInsideRef.current) haptic();
    pointerInsideRef.current = true;
    void syncInteractive();
  };

  const handleMouseOut = (event: ReactMouseEvent<HTMLFieldSetElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    pointerInsideRef.current = false;
    if (viewStateRef.current === "compact" && !focusInsideRef.current) applyQueuedMessage();
    void syncInteractive();
  };

  const handleFocus = (event: React.FocusEvent<HTMLFieldSetElement>) => {
    if (!isTextField(event.target)) return;
    focusInsideRef.current = true;
    keyboardInsideRef.current = true;
    void syncInteractive();
  };

  const handleBlur = (event: React.FocusEvent<HTMLFieldSetElement>) => {
    if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
      if (!isTextField(event.relatedTarget)) {
        focusInsideRef.current = false;
        keyboardInsideRef.current = false;
        void syncInteractive();
      }
      return;
    }
    focusInsideRef.current = false;
    keyboardInsideRef.current = false;
    if (viewStateRef.current === "compact" && !pointerInsideRef.current) applyQueuedMessage();
    void syncInteractive();
  };

  const handlePointerDown = async (event: ReactPointerEvent<HTMLFieldSetElement>) => {
    const field = event.target;
    if (!isTextField(field)) return;
    if (!keyboardInsideRef.current) {
      keyboardInsideRef.current = true;
      await syncInteractive();
    }
    if (keyboardInsideRef.current && document.activeElement !== field) {
      field.focus();
    }
  };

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
        setViewOverride("auto");
        focusInsideRef.current = false;
        keyboardInsideRef.current = false;
        const shouldBlur = reason !== "keyboard" && document.activeElement instanceof HTMLElement;
        if (reason === "escape") {
          queueMicrotask(() => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
            void syncInteractive(false);
          });
        } else {
          if (shouldBlur) (document.activeElement as HTMLElement).blur();
          void syncInteractive(false);
        }
        if (!pointerInsideRef.current) {
          applyQueuedMessage();
        }
      } else {
        void syncInteractive(true);
      }
    },
    [applyQueuedMessage, haptic, syncInteractive],
  );

  const collapseAndRun = useCallback(
    (action: () => Promise<void>) => {
      haptic();
      pointerInsideRef.current = false;
      focusInsideRef.current = false;
      keyboardInsideRef.current = false;
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      setPinned(false);
      setViewOverride("auto");
      setViewState("compact");
      void host.notchInteractive(false, false, false).catch(() => {});
      void action().catch(() => {});
    },
    [haptic, host],
  );

  const openAppWindow = useCallback(() => {
    collapseAndRun(() => host.showWindow("popover"));
  }, [collapseAndRun, host]);

  const openMainApp = useCallback(() => {
    collapseAndRun(() => host.notchOpenApp());
  }, [collapseAndRun, host]);

  const openPrefs = useCallback(() => {
    collapseAndRun(() => host.showWindow("prefs"));
  }, [collapseAndRun, host]);

  const collapseFromAction = useCallback(() => {
    focusInsideRef.current = false;
    keyboardInsideRef.current = false;
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    setPinned(false);
    setViewOverride("auto");
    setViewState("compact");
    if (!pointerInsideRef.current) {
      void host.notchInteractive(false, false, false).catch(() => {});
      applyQueuedMessage();
    } else {
      void syncInteractive(false);
    }
  }, [applyQueuedMessage, host, syncInteractive]);

  const collapseFromButton = useCallback(() => {
    haptic();
    collapseFromAction();
  }, [collapseFromAction, haptic]);

  const togglePin = useCallback(() => {
    haptic();
    setPinned((cur) => !cur);
  }, [haptic]);

  const nw = info?.width ?? 0;
  const nh = info?.height ?? 0;
  const idleFoldedIntoNotch = Boolean(
    info && compactLayoutPresentation.mode === "idle" && !hovered && viewState === "compact",
  );
  const compactWidth =
    info === null
      ? undefined
      : idleFoldedIntoNotch
        ? nw
        : compactLayoutPresentation.status
          ? statusWidth(nw, compactLayoutPresentation.status)
          : nw + DYNAMIC_ISLAND_COMPACT_EAR_TRACK_WIDTH * 2;

  const hasStatusBadge = targetPresentation.status !== null;
  const hasSwitchableTasks = Boolean(targetPresentation.message) && targetPresentation.state.work.length > 0;
  const showingTasks = hasSwitchableTasks && viewOverride === "tasks";
  const isWidePanel =
    !showingTasks &&
    (targetPresentation.mode === "takeover" ||
      targetPresentation.mode === "approval" ||
      targetPresentation.mode === "question" ||
      targetPresentation.mode === "failed" ||
      targetPresentation.mode === "message" ||
      targetPresentation.mode === "done");

  const modeClassName =
    targetPresentation.mode === "message"
      ? "dynamic-island-message-first"
      : targetPresentation.mode === "done" || targetPresentation.mode === "paused"
        ? "dynamic-island-working"
        : `dynamic-island-${targetPresentation.mode}`;

  const islandClasses = [
    "talos-dynamic-island",
    modeClassName,
    hasStatusBadge ? "dynamic-island-status" : undefined,
    idleFoldedIntoNotch ? "dynamic-island-idle-in-notch" : undefined,
    isWidePanel ? "dynamic-island-panel-wide" : undefined,
  ]
    .filter(Boolean)
    .join(" ");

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
              displayMode="notch"
              notchSize={info}
              usingComputer={targetPresentation.usingComputer}
              extendedHoverArea
              onStateChange={handleStateChange}
              compactWidth={compactWidth}
              compactHeight={nh}
              compactContentFollowsResize={!modeTransitioning}
              hoverBehavior="expand"
              preventHoverCollapse={pinned || held}
              hoverContentMotion={TALOS_COMPACT_HOVER_MOTION}
              onHoverChange={setHovered}
              className={islandClasses}
              compactLeading={
                <IslandModeSwap
                  slot="compact-leading"
                  mode={targetPresentation.mode}
                  outgoingMode={outgoingPresentation?.mode}
                  outgoingNode={
                    outgoingPresentation ? <CompactLeading presentation={outgoingPresentation} homes={homes} /> : null
                  }
                >
                  <CompactLeading presentation={targetPresentation} homes={homes} />
                </IslandModeSwap>
              }
              compactTrailing={
                <IslandModeSwap
                  slot="compact-trailing"
                  mode={targetPresentation.mode}
                  outgoingMode={outgoingPresentation?.mode}
                  outgoingNode={
                    outgoingPresentation ? (
                      <CompactTrailing presentation={outgoingPresentation} hovered={hovered} />
                    ) : null
                  }
                >
                  <CompactTrailing presentation={targetPresentation} hovered={hovered} />
                </IslandModeSwap>
              }
              expandedContent={
                <IslandModeSwap
                  slot="expanded"
                  block
                  mode={targetPresentation.mode}
                  outgoingMode={outgoingPresentation?.mode}
                  outgoingNode={
                    outgoingPresentation ? (
                      <ExpandedContent
                        presentation={outgoingPresentation}
                        homes={homes}
                        now={now}
                        pinned={pinned}
                        showingTasks={
                          Boolean(outgoingPresentation.message) &&
                          outgoingPresentation.state.work.length > 0 &&
                          viewOverride === "tasks"
                        }
                        onToggleView={() => setViewOverride((v) => (v === "tasks" ? "auto" : "tasks"))}
                        onTogglePin={togglePin}
                        onCollapse={collapseFromButton}
                        onHold={setHeld}
                        onAct={haptic}
                        onDoneMessage={dropMessage}
                        onActionCollapse={collapseFromAction}
                        onOpenApp={openAppWindow}
                        onOpenMainApp={openMainApp}
                        onOpenPrefs={openPrefs}
                      />
                    ) : null
                  }
                >
                  <ExpandedContent
                    presentation={targetPresentation}
                    homes={homes}
                    now={now}
                    pinned={pinned}
                    showingTasks={showingTasks}
                    onToggleView={() => setViewOverride((v) => (v === "tasks" ? "auto" : "tasks"))}
                    onTogglePin={togglePin}
                    onCollapse={collapseFromButton}
                    onHold={setHeld}
                    onAct={haptic}
                    onDoneMessage={dropMessage}
                    onActionCollapse={collapseFromAction}
                    onOpenApp={openAppWindow}
                    onOpenMainApp={openMainApp}
                    onOpenPrefs={openPrefs}
                  />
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

function CompactLeading({ presentation, homes }: { presentation: Presentation; homes: Home[] }) {
  if (presentation.mode === "idle") {
    return (
      <span className="dynamic-island-surface-leading-anchor" data-island-spatial-anchor="center">
        <DougLogoImage size={20} className="dynamic-island-surface-logo" />
      </span>
    );
  }

  const status = presentation.status;
  if (!status) return null;

  if (presentation.mode === "working" || presentation.mode === "paused") {
    const isWorking = presentation.mode === "working";
    const fallbackHome = homes[0];
    return (
      <span
        className="dynamic-island-surface-leading-anchor dynamic-island-surface-compact-identity"
        data-island-spatial-anchor="center"
      >
        <span className="dynamic-island-surface-avatar-stack">
          {status.faces.map((face) => (
            <span
              key={face.id || face.name || fallbackHome?.homeId || "a"}
              className="dynamic-island-surface-avatar-stack-item"
            >
              <AgentFace agent={face} size="xs" state={isWorking ? "writing" : "waiting"} />
            </span>
          ))}
        </span>
        {status.name && (
          <span className="dynamic-island-surface-compact-name" data-island-motion-content="">
            {status.name}
          </span>
        )}
      </span>
    );
  }

  const primaryFace = status.faces[0];
  if (!primaryFace) return null;
  const faceState = presentation.mode === "takeover" ? "waiting" : undefined;
  const faceExpression = presentation.mode === "message" || presentation.mode === "done" ? "happy" : undefined;

  return (
    <span
      className="dynamic-island-surface-leading-anchor dynamic-island-surface-compact-identity"
      data-island-spatial-anchor="center"
    >
      <AgentFace agent={primaryFace} size="xs" state={faceState} expression={faceExpression} />
      {status.name && (
        <span className="dynamic-island-surface-compact-name" data-island-motion-content="">
          {status.name}
        </span>
      )}
    </span>
  );
}

function CompactTrailing({ presentation, hovered }: { presentation: Presentation; hovered: boolean }) {
  if (presentation.mode === "idle") {
    return (
      <span className="dynamic-island-surface-content-swap dynamic-island-surface-compact-swap">
        <IdleGreetingEmoji moving={hovered} />
      </span>
    );
  }

  const status = presentation.status;
  if (!status) return null;

  return (
    <span className="dynamic-island-surface-content-swap dynamic-island-surface-compact-swap">
      <CompactStatusBadge badge={status.badge} label={status.label} />
    </span>
  );
}

function CompactStatusBadge({ badge, label }: { badge: CompactStatus["badge"]; label: string }) {
  const badgeClass =
    badge === "working"
      ? "dynamic-island-surface-working-badge"
      : badge === "message"
        ? "dynamic-island-surface-message-badge"
        : badge === "question"
          ? "dynamic-island-surface-question-badge"
          : badge === "approval" || badge === "paused"
            ? "dynamic-island-surface-approval-badge"
            : badge === "takeover"
              ? "dynamic-island-surface-takeover-badge"
              : badge === "done"
                ? "dynamic-island-surface-working-badge"
                : "dynamic-island-surface-failed-badge";

  return (
    <span
      className={`dynamic-island-surface-status-badge ${badgeClass}`}
      data-island-spatial-anchor="end"
      data-island-motion-content=""
      aria-hidden="true"
    >
      {badge === "working" ? (
        <span className="dynamic-island-surface-status-badge-icon">
          <Spinner size={12} />
        </span>
      ) : badge === "message" ? (
        <Icon name="message" size={14} className="dynamic-island-surface-status-badge-icon" />
      ) : badge === "question" ? (
        <Icon name="question" size={14} className="dynamic-island-surface-status-badge-icon" />
      ) : badge === "approval" || badge === "done" ? (
        <Icon name="check" size={14} className="dynamic-island-surface-status-badge-icon" />
      ) : badge === "takeover" ? (
        <Icon name="computerMac" size={14} className="dynamic-island-surface-status-badge-icon" />
      ) : badge === "paused" ? (
        <Icon name="pause" size={14} className="dynamic-island-surface-status-badge-icon" />
      ) : (
        <Icon name="alert" size={14} className="dynamic-island-surface-status-badge-icon" />
      )}
      <span className="dynamic-island-surface-status-badge-label">{label}</span>
    </span>
  );
}

function IdleGreetingEmoji({ moving }: { moving: boolean }) {
  const [index, setIndex] = useState(0);
  const [activeSlot, setActiveSlot] = useState<0 | 1>(0);
  const [firstEmoji, setFirstEmoji] = useState<IdleGreetingEmoji>(IDLE_GREETING_EMOJIS[0]);
  const [secondEmoji, setSecondEmoji] = useState<IdleGreetingEmoji>(IDLE_GREETING_EMOJIS[0]);
  const layersRef = useRef<[HTMLSpanElement | null, HTMLSpanElement | null]>([null, null]);
  const motionsRef = useRef<[Animation[], Animation[]]>([[], []]);
  const frameRef = useRef<number | undefined>(undefined);
  const indexRef = useRef(index);
  const activeSlotRef = useRef(activeSlot);
  const firstEmojiRef = useRef(firstEmoji);
  const secondEmojiRef = useRef(secondEmoji);
  indexRef.current = index;
  activeSlotRef.current = activeSlot;
  firstEmojiRef.current = firstEmoji;
  secondEmojiRef.current = secondEmoji;

  const playSlotMotion = useCallback((slot: 0 | 1, emoji: IdleGreetingEmoji, shouldMove: boolean) => {
    for (const anim of motionsRef.current[slot]) anim.cancel();
    motionsRef.current[slot] = [];
    const layer = layersRef.current[slot];
    if (!layer || !shouldMove || prefersReducedMotion()) return;
    motionsRef.current[slot] = playIdleGreetingMotion(IDLE_GREETING_NAMES[emoji], layer);
  }, []);

  useEffect(() => {
    if (!moving || frameRef.current !== undefined) return;
    const slot = activeSlotRef.current;
    if (motionsRef.current[slot].some((anim) => anim.playState === "running")) return;
    playSlotMotion(slot, slot === 0 ? firstEmojiRef.current : secondEmojiRef.current, true);
  }, [moving, playSlotMotion]);

  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => {
      const nextIndex = (indexRef.current + 1) % IDLE_GREETING_EMOJIS.length;
      const nextEmoji = IDLE_GREETING_EMOJIS[nextIndex] ?? IDLE_GREETING_EMOJIS[0];
      const nextSlot: 0 | 1 = activeSlotRef.current === 0 ? 1 : 0;
      if (nextSlot === 0) setFirstEmoji(nextEmoji);
      else setSecondEmoji(nextEmoji);
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = undefined;
        setIndex(nextIndex);
        setActiveSlot(nextSlot);
        playSlotMotion(nextSlot, nextEmoji, true);
      });
    }, IDLE_GREETING_INTERVAL);
    return () => clearInterval(timer);
  }, [moving, playSlotMotion]);

  useEffect(
    () => () => {
      if (frameRef.current !== undefined) cancelAnimationFrame(frameRef.current);
      for (const anim of [...motionsRef.current[0], ...motionsRef.current[1]]) anim.cancel();
    },
    [],
  );

  return (
    <span
      className="dynamic-island-surface-idle-greeting"
      data-active-slot={activeSlot}
      data-island-motion-content=""
      data-island-spatial-anchor="end"
      aria-hidden="true"
    >
      <span
        ref={(el) => {
          layersRef.current[0] = el;
        }}
        className="dynamic-island-surface-idle-greeting-layer"
        data-greeting={IDLE_GREETING_NAMES[firstEmoji]}
        data-active={activeSlot === 0 ? "true" : undefined}
      >
        <IdleGreetingCard emoji={firstEmoji} />
      </span>
      <span
        ref={(el) => {
          layersRef.current[1] = el;
        }}
        className="dynamic-island-surface-idle-greeting-layer"
        data-greeting={IDLE_GREETING_NAMES[secondEmoji]}
        data-active={activeSlot === 1 ? "true" : undefined}
      >
        <IdleGreetingCard emoji={secondEmoji} />
      </span>
    </span>
  );
}

function IdleGreetingCard({ emoji }: { emoji: IdleGreetingEmoji }) {
  const back = IDLE_GREETING_BACKS[emoji];
  return (
    <span className="dynamic-island-surface-idle-greeting-card">
      <span className="dynamic-island-surface-idle-greeting-face">
        {emoji === "✨"
          ? SPARKLE_STAR_CLASSES.map((starClass) => (
              <span key={starClass} className={starClass}>
                {emoji}
              </span>
            ))
          : emoji}
      </span>
      {back && (
        <span className="dynamic-island-surface-idle-greeting-face dynamic-island-surface-idle-greeting-face-back">
          {back}
        </span>
      )}
    </span>
  );
}

function badgeClassFor(badge: CompactStatus["badge"]): string {
  switch (badge) {
    case "working":
    case "done":
      return "dynamic-island-surface-working-badge";
    case "message":
      return "dynamic-island-surface-message-badge";
    case "question":
      return "dynamic-island-surface-question-badge";
    case "approval":
    case "paused":
      return "dynamic-island-surface-approval-badge";
    case "takeover":
      return "dynamic-island-surface-takeover-badge";
    default:
      return "dynamic-island-surface-failed-badge";
  }
}

function ExpandedContent({
  presentation,
  homes,
  now,
  pinned,
  showingTasks,
  onToggleView,
  onTogglePin,
  onCollapse,
  onHold,
  onAct,
  onDoneMessage,
  onActionCollapse,
  onOpenApp,
  onOpenMainApp,
  onOpenPrefs,
}: {
  presentation: Presentation;
  homes: Home[];
  now: number;
  pinned: boolean;
  showingTasks: boolean;
  onToggleView: () => void;
  onTogglePin: () => void;
  onCollapse: () => void;
  onHold: (held: boolean) => void;
  onAct: () => void;
  onDoneMessage: () => void;
  onActionCollapse: () => void;
  onOpenApp: () => void;
  onOpenMainApp: () => void;
  onOpenPrefs: () => void;
}) {
  const { t, i18n } = useTranslation();
  const canSwitchTasks = Boolean(presentation.message) && presentation.state.work.length > 0;
  const activeMode: PresentationMode = showingTasks
    ? presentation.state.kind === "paused"
      ? "paused"
      : "working"
    : presentation.mode;

  let headerPill: ReactNode;
  let headerContext: string | null = null;

  if (canSwitchTasks && presentation.message) {
    const taskCount = presentation.state.work.length;
    headerPill = showingTasks ? (
      <button type="button" className="notch-pill" onClick={onToggleView}>
        <Icon name="chevronLeft" size={14} />
        <span>{t(`desktop.notch.badge.${presentation.mode}`)}</span>
      </button>
    ) : (
      <button type="button" className="notch-pill" onClick={onToggleView}>
        <Icon name="chevronLeft" size={14} />
        <span>{`${t("desktop.notch.tasks")} · ${taskCount}`}</span>
      </button>
    );
    headerContext = showingTasks
      ? t("desktop.notch.here")
      : [presentation.message.orgName, presentation.message.label].filter(Boolean).join(" · ") || null;
  } else {
    const pillLabel =
      activeMode === "working"
        ? t("desktop.notch.tasks")
        : activeMode === "paused"
          ? t("desktop.status.paused")
          : activeMode === "takeover"
            ? t("desktop.notch.badge.takeover")
            : activeMode === "done"
              ? t("desktop.notch.tasks")
              : activeMode === "idle"
                ? t("desktop.tray.label")
                : t(`desktop.notch.badge.${activeMode}`);
    headerPill = (
      <span className="notch-pill">
        <span>{pillLabel}</span>
      </span>
    );
    if (presentation.message) {
      headerContext = [presentation.message.orgName, presentation.message.label].filter(Boolean).join(" · ") || null;
    } else if (activeMode === "takeover") {
      const firstHelp = presentation.state.help[0];
      const home = firstHelp ? homes.find((h) => h.homeId === firstHelp.homeId) : undefined;
      headerContext = home?.status?.org?.name || t("desktop.notch.here");
    } else if (activeMode === "working" || activeMode === "paused") {
      headerContext = t("desktop.notch.here");
    } else if (activeMode === "done" && presentation.done) {
      const home = homes.find((h) => h.homeId === presentation.done?.work.homeId);
      headerContext = home?.status?.org?.name || t("desktop.notch.here");
    } else {
      headerContext = t("desktop.notch.here");
    }
  }

  let body: ReactNode;
  if (showingTasks) {
    body = <WorkingBento homes={homes} state={presentation.state} now={now} onAct={onAct} onOpenApp={onOpenApp} />;
  } else if (presentation.mode === "takeover") {
    body = (
      <TakeoverBento
        homes={homes}
        helpList={presentation.state.help}
        workList={presentation.state.work}
        onAct={onAct}
        onCollapse={onActionCollapse}
      />
    );
  } else if (presentation.message) {
    body = (
      <MessageBento
        key={presentation.message.id}
        home={homes.find((h) => h.status?.org?.id === presentation.message?.orgId)}
        message={presentation.message}
        now={now}
        onHold={onHold}
        onAct={onAct}
        onDone={onDoneMessage}
      />
    );
  } else if (presentation.mode === "done" && presentation.done) {
    body = (
      <DoneBento
        home={homes.find((h) => h.homeId === presentation.done?.work.homeId)}
        done={presentation.done}
        onOpenApp={onOpenApp}
      />
    );
  } else if (presentation.mode === "idle") {
    body = <IdleBento homes={homes} onAct={onAct} onOpenMainApp={onOpenMainApp} />;
  } else {
    body = <WorkingBento homes={homes} state={presentation.state} now={now} onAct={onAct} onOpenApp={onOpenApp} />;
  }

  const timeText = clock(new Date(now).toISOString(), i18n.language, new Date(now));
  const onlineCount = homes.filter((h) => h.status?.connection === "online").length;
  const activeOrgsCount = new Set(presentation.state.work.map((w) => w.homeId)).size;

  let floatText: string;
  if (activeMode === "paused") {
    floatText = `${t("desktop.status.paused")} · ${presentation.state.work.length} ${t("desktop.notch.tasksWord")}`;
  } else if (activeMode === "working") {
    floatText = `${presentation.state.work.length} ${t("desktop.notch.tasksWord")} · ${t("desktop.orgCount", { count: activeOrgsCount })}`;
  } else if (presentation.message) {
    const when = presentation.message.at ? since(presentation.message.at, t, now) : "";
    floatText = [t(`desktop.notch.badge.${presentation.mode}`), presentation.message.agent?.name, when]
      .filter(Boolean)
      .join(" · ");
  } else if (activeMode === "takeover") {
    floatText = `${t("desktop.notch.badge.takeover")} · ${presentation.state.help.length}`;
  } else if (activeMode === "done" && presentation.done) {
    floatText = `${t("desktop.notch.badge.working")} · ${elapsedClock(presentation.done.ms)}`;
  } else {
    floatText = `${t("desktop.notch.online")} ${onlineCount}/${homes.length} · ${t("desktop.notch.here")}`;
  }

  return (
    <div className="notch-panel-root">
      <div className="notch-expanded">
        <header className="notch-header" data-island-motion-content="">
          <div className="notch-header-left">
            {headerPill}
            {headerContext && <span className="notch-header-context">{headerContext}</span>}
          </div>
          <div className="notch-header-controls">
            <button
              type="button"
              className="notch-icon-btn"
              data-active={pinned ? "true" : undefined}
              aria-pressed={pinned}
              aria-label={pinned ? t("desktop.notch.unpin") : t("desktop.notch.pin")}
              onClick={onTogglePin}
            >
              <Icon name="pin" size={14} />
            </button>
            <button
              type="button"
              className="notch-icon-btn"
              aria-label={t("desktop.notch.collapse")}
              onClick={onCollapse}
            >
              <Icon name="chevronUp" size={14} />
            </button>
          </div>
        </header>

        <div className="notch-body" data-island-motion-content="">
          {body}
        </div>

        <footer className="notch-footer" data-island-motion-content="">
          <span className="notch-footer-meta">{`${t("desktop.notch.here")} · ${timeText}`}</span>
          <div className="notch-footer-actions">
            <button
              type="button"
              className="notch-icon-btn"
              aria-label={t("desktop.notch.openApp")}
              onClick={onOpenMainApp}
            >
              <Icon name="external" size={14} />
            </button>
            <button type="button" className="notch-icon-btn" aria-label={t("desktop.tray.prefs")} onClick={onOpenPrefs}>
              <Icon name="settings" size={14} />
            </button>
          </div>
        </footer>
      </div>

      <div className="notch-float-dock" data-island-motion-content="">
        <div className="notch-float-pill">
          <span className={`notch-float-ring notch-float-ring--${activeMode}`} aria-hidden="true" />
          <span>{floatText}</span>
        </div>
      </div>
    </div>
  );
}

function TakeoverBento({
  homes,
  helpList,
  workList,
  onAct,
  onCollapse,
}: {
  homes: Home[];
  helpList: NotchHelp[];
  workList: NotchWork[];
  onAct: () => void;
  onCollapse: () => void;
}) {
  const { t } = useTranslation();
  const host = useHost();
  const store = useStore();
  const primary = helpList[0];
  if (!primary) return null;

  const homeOf = (id: string) => homes.find((h) => h.homeId === id);
  const primaryHome = homeOf(primary.homeId);
  const agent = agentOf(primaryHome, { id: primary.agentId, name: t("desktop.notch.someAgent") });
  const titleParts = splitAgentTitle(t("desktop.notch.needs", { agent: "\u0000" }));
  const detail = [primary.host, primary.request].filter(Boolean).join(" · ");
  const macDesktopWork = workList.find((w) => w.macDesktop);

  const openHelp = (item: NotchHelp) => {
    onAct();
    const h = homeOf(item.homeId);
    const server = h ? homeServer(h) : null;
    if (server) void host.openExternal(siteLink(server, item.link, server)).catch(() => {});
    onCollapse();
  };

  return (
    <article className="notch-body">
      <div className="notch-bento">
        <div className="notch-hero-head">
          <span className="notch-hero-avatar">
            <AgentFace agent={agent} size="sm" state="waiting" />
          </span>
          <div className="notch-hero-title">
            <span className="notch-hero-name">
              {titleParts.before ? `${titleParts.before} ${agent.name}` : agent.name}
            </span>
            {titleParts.after && <span className="notch-hero-status">{titleParts.after}</span>}
          </div>
          <div className="notch-hero-meta">
            <span className="dynamic-island-surface-status-badge dynamic-island-surface-takeover-badge">
              {t("desktop.notch.badge.takeover")}
            </span>
          </div>
        </div>
        {detail && <p className="notch-hero-body">{detail}</p>}
      </div>

      {helpList.length > 1 && (
        <div className="notch-bento notch-bento--list">
          <div className="notch-task-list">
            {helpList.slice(1).map((item) => {
              const extraAgent = agentOf(homeOf(item.homeId), { id: item.agentId, name: t("desktop.notch.someAgent") });
              const extraDetail = [item.host, item.request].filter(Boolean).join(" · ");
              return (
                <div key={item.key} className="notch-task-row-wrap">
                  <button type="button" className="notch-task-row" onClick={() => openHelp(item)}>
                    <span className="notch-task-avatar">
                      <AgentFace agent={extraAgent} size="sm" state="waiting" />
                    </span>
                    <span className="notch-task-copy">
                      <strong>{t("desktop.notch.needs", { agent: extraAgent.name })}</strong>
                      {extraDetail && <small>{extraDetail}</small>}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      <div className="notch-actions">
        {macDesktopWork && (
          <Button
            size="sm"
            variant="danger"
            icon="stop"
            onClick={() => {
              onAct();
              void store.request(macDesktopWork.homeId, { type: "desktop.stop" }).catch(() => {});
            }}
          >
            {t("desktop.notch.stop")}
          </Button>
        )}
        <Button size="sm" variant="primary" icon="pointer" onClick={() => openHelp(primary)}>
          {t("desktop.notch.open")}
        </Button>
      </div>
    </article>
  );
}

const SPARK_SLOTS = 24;

function sparkHeights(work: readonly NotchWork[], now: number): number[] {
  const heights = Array.from({ length: SPARK_SLOTS }, (_, i) => 16 + ((i * 5 + 3) % 16));
  if (work.length === 0) return heights;
  const ages = work.map((w, idx) => {
    const parsed = w.startedAt ? Date.parse(w.startedAt) : Number.NaN;
    return Number.isFinite(parsed) ? Math.max(4, (now - parsed) / 1000) : 14 + idx * 11;
  });
  const maxAge = Math.max(...ages, 30);
  for (let idx = 0; idx < work.length; idx++) {
    const age = ages[idx] ?? 14;
    const ratio = Math.min(1, Math.sqrt(age / maxAge));
    const slot = Math.min(
      SPARK_SLOTS - 2,
      Math.max(2, Math.round(((idx + 0.5) / work.length) * (SPARK_SLOTS - 4)) + 2),
    );
    const peak = Math.round(40 + ratio * 56);
    heights[slot] = Math.max(heights[slot] ?? 0, peak);
    heights[slot - 1] = Math.max(heights[slot - 1] ?? 0, Math.round(peak * 0.72));
    heights[slot + 1] = Math.max(heights[slot + 1] ?? 0, Math.round(peak * 0.66));
    if (slot - 2 >= 0) heights[slot - 2] = Math.max(heights[slot - 2] ?? 0, Math.round(peak * 0.44));
    if (slot + 2 < SPARK_SLOTS) heights[slot + 2] = Math.max(heights[slot + 2] ?? 0, Math.round(peak * 0.42));
  }
  return heights;
}

function WorkingBento({
  homes,
  state,
  now,
  onAct,
  onOpenApp,
}: {
  homes: Home[];
  state: NotchState;
  now: number;
  onAct: () => void;
  onOpenApp: () => void;
}) {
  const { t, i18n } = useTranslation();
  const store = useStore();
  const toast = useToast();
  const [pending, run] = usePending<"resume">();
  const [selectedOrg, setSelectedOrg] = useState<string>("all");
  const [sectionTab, setSectionTab] = useState<"all" | "commands" | "agents">("all");

  if (selectedOrg !== "all" && !homes.some((h) => h.homeId === selectedOrg)) {
    setSelectedOrg("all");
  }

  const homeOf = (id: string) => homes.find((h) => h.homeId === id);
  const isPaused = state.kind === "paused";
  const orgTabs = homes.filter((h) => h.status?.paired || state.work.some((w) => w.homeId === h.homeId));
  const visibleWork = selectedOrg === "all" ? state.work : state.work.filter((w) => w.homeId === selectedOrg);

  const oldest = oldestStart(visibleWork);
  const oldestElapsed = oldest !== null ? elapsedClock(now - oldest) : "0:00";
  let newest: number | null = null;
  for (const w of visibleWork) {
    const at = w.startedAt ? Date.parse(w.startedAt) : Number.NaN;
    if (Number.isFinite(at) && (newest === null || at > newest)) newest = at;
  }
  const newestElapsed = newest !== null ? elapsedClock(now - newest) : "0:00";

  const uniqueAgentsMap = new Map<string, { name: string; agent: ControlAgent | null; count: number; busy: number }>();
  for (const w of visibleWork) {
    const home = homeOf(w.homeId);
    const resolved = w.agent ? agentOf(home, w.agent) : null;
    const name = resolved?.name || t("desktop.notch.someAgent");
    const id = resolved?.id || name;
    const prev = uniqueAgentsMap.get(id);
    uniqueAgentsMap.set(id, {
      name,
      agent: resolved,
      count: (prev?.count ?? 0) + 1,
      busy: (prev?.busy ?? 0) + (w.command ? 3 : 2),
    });
  }
  const agentSummaries = [...uniqueAgentsMap.values()];
  const commandCount = visibleWork.filter((w) => Boolean(w.command)).length;
  const browserCount = visibleWork.filter((w) => w.browser || w.use === "browser" || w.use === "computer").length;
  const activeHomesCount = new Set(visibleWork.map((w) => w.homeId)).size;
  const pendingRequests =
    homes
      .filter((h) => selectedOrg === "all" || h.homeId === selectedOrg)
      .reduce((sum, h) => sum + h.requests.length, 0) +
    (selectedOrg === "all" ? state.help.length : state.help.filter((help) => help.homeId === selectedOrg).length);
  const onlineCount = homes.filter((h) => h.status?.connection === "online").length;

  const selectedHome = selectedOrg === "all" ? null : homeOf(selectedOrg);
  const envTitle =
    selectedHome?.status?.org?.name ||
    (onlineCount > 0 ? t("desktop.status.connected") : t("desktop.tray.waitingConnection"));
  const fillPercent = Math.min(100, Math.max(18, 22 + visibleWork.length * 14));
  const bars = sparkHeights(visibleWork, now);
  const filteredRows = sectionTab === "commands" ? visibleWork.filter((w) => Boolean(w.command)) : visibleWork;

  const resume = () => {
    onAct();
    void run("resume", () =>
      store.requestAll({ type: "resume" }).catch(() => toast(t("desktop.common.error"), "alert")),
    );
  };

  return (
    <div className="notch-body">
      {orgTabs.length > 0 && (
        <div className="notch-tabs">
          <button
            type="button"
            className="notch-tab"
            data-active={selectedOrg === "all" ? "true" : undefined}
            onClick={() => setSelectedOrg("all")}
          >
            <span>{t("desktop.notch.all")}</span>
          </button>
          {orgTabs.map((h) => {
            const name = h.status?.org?.name || t("desktop.notch.here");
            const initial = name.trim().slice(0, 1).toUpperCase() || "D";
            return (
              <button
                key={h.homeId}
                type="button"
                className="notch-tab"
                data-active={selectedOrg === h.homeId ? "true" : undefined}
                onClick={() => setSelectedOrg((cur) => (cur === h.homeId ? "all" : h.homeId))}
              >
                <span className="notch-tab-badge" aria-hidden="true">
                  {initial}
                </span>
                <span>{name}</span>
              </button>
            );
          })}
        </div>
      )}

      <div className="notch-bento-grid">
        <div className="notch-bento notch-bento-card">
          <div className="notch-kpi-head">
            <span className="notch-kpi-eyebrow">
              <span>{t("desktop.notch.running")}</span>
            </span>
            <span className="notch-kpi-right">
              {selectedHome?.status?.org?.name || t("desktop.orgCount", { count: activeHomesCount })}
            </span>
          </div>

          <div className="notch-kpi-row">
            <div className="notch-kpi-value-wrap">
              <span className="notch-kpi-value">{visibleWork.length}</span>
              <span className="notch-kpi-unit">{t("desktop.notch.tasksWord")}</span>
            </div>
            <span className="notch-kpi-right">{`${agentSummaries.length} ${t("desktop.notch.agentsWord")}`}</span>
          </div>

          <div className="notch-bar-track" aria-hidden="true">
            <div
              className={`notch-bar-fill ${isPaused ? "notch-bar-fill--paused" : ""}`}
              style={{ width: `${fillPercent}%` }}
            />
          </div>

          <div className="notch-submetrics">
            <div className="notch-submetric">
              <span className="notch-submetric-label">{t("desktop.notch.commands")}</span>
              <span className="notch-submetric-val">{commandCount}</span>
            </div>
            <div className="notch-submetric">
              <span className="notch-submetric-label">{t("desktop.tools.browserName")}</span>
              <span className="notch-submetric-val">{browserCount}</span>
            </div>
            <div className="notch-submetric">
              <span className="notch-submetric-label">{t("desktop.tray.requests")}</span>
              <span className="notch-submetric-val">{pendingRequests}</span>
            </div>
          </div>
        </div>

        <div className="notch-bento notch-bento-card">
          <div className="notch-env-card-top">
            <span className="notch-kpi-eyebrow">{t("desktop.notch.environment")}</span>
            <strong className="notch-env-title">{envTitle}</strong>
          </div>

          {isPaused ? (
            <>
              <p className="notch-kpi-sub">{t("desktop.notch.pausedBody")}</p>
              <Button
                size="sm"
                variant="primary"
                icon="play"
                disabled={pending === "resume"}
                loading={pending === "resume"}
                onClick={resume}
              >
                {t("desktop.notch.resume")}
              </Button>
            </>
          ) : (
            <>
              <div className="notch-env-stat">
                <span>{t("desktop.notch.workspaces")}</span>
                <strong>{`${onlineCount}/${homes.length}`}</strong>
              </div>
              <div className="notch-env-chip-row">
                <span className="notch-env-chip" aria-hidden="true">
                  <Icon name="computerMac" size={16} />
                </span>
                <div className="notch-env-chip-meta">
                  <span className="notch-env-chip-label">{t("desktop.notch.longest")}</span>
                  <span className="notch-env-chip-val">{oldestElapsed}</span>
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="notch-bento notch-rhythm-card">
        <div className="notch-rhythm-col">
          <span className="notch-submetric-label">{t("desktop.notch.latest")}</span>
          <time className="notch-rhythm-val">{newestElapsed}</time>
          <span className="notch-submetric-label">{t("desktop.notch.running")}</span>
        </div>

        <div className="notch-spark-bars" aria-hidden="true">
          {bars.map((h, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed 24-slot visual column chart
              key={i}
              className={`notch-spark-bar ${h >= 78 ? "notch-spark-bar--peak" : h >= 48 ? "notch-spark-bar--mid" : ""}`}
              style={{ height: `${h}%` }}
            />
          ))}
        </div>

        <div className="notch-rhythm-col notch-rhythm-col--end">
          <span className="notch-submetric-label">{t("desktop.notch.agents")}</span>
          <span className="notch-rhythm-val">{agentSummaries.length}</span>
          <span className="notch-submetric-label">{`${t("desktop.notch.online")} ${onlineCount}/${homes.length}`}</span>
        </div>
      </div>

      <div className="notch-bento notch-bento--section">
        <div className="notch-section-head">
          <span className="notch-section-title">{t("desktop.notch.inProgress")}</span>
          <div className="notch-seg" role="tablist" aria-label={t("desktop.notch.inProgress")}>
            <button
              type="button"
              role="tab"
              aria-selected={sectionTab === "all"}
              className="notch-seg-btn"
              data-active={sectionTab === "all" ? "true" : undefined}
              onClick={() => setSectionTab("all")}
            >
              {t("desktop.notch.all")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sectionTab === "commands"}
              className="notch-seg-btn"
              data-active={sectionTab === "commands" ? "true" : undefined}
              onClick={() => setSectionTab("commands")}
            >
              {t("desktop.notch.commands")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sectionTab === "agents"}
              className="notch-seg-btn"
              data-active={sectionTab === "agents" ? "true" : undefined}
              onClick={() => setSectionTab("agents")}
            >
              {t("desktop.notch.agents")}
            </button>
          </div>
        </div>

        <div className="notch-list-scroll">
          {sectionTab === "agents" ? (
            <div className="notch-agent-grid">
              {agentSummaries.map(({ name, agent, count, busy }) => (
                <div key={agent?.id || name} className="notch-agent-tile">
                  <div className="notch-agent-tile-id">
                    <span className="notch-task-avatar" aria-hidden="true">
                      {agent ? (
                        <AgentFace agent={agent} size="sm" state={isPaused ? "waiting" : "writing"} />
                      ) : (
                        <BrandFace size="sm" />
                      )}
                    </span>
                    <span className="notch-agent-tile-name">{`${name} · ${count}`}</span>
                  </div>
                  <div className="notch-heat-cells" aria-hidden="true">
                    {Array.from({ length: 10 }, (_, idx) => {
                      const lvl = idx < busy ? (idx < 2 ? "3" : idx < busy - 1 ? "2" : "1") : undefined;
                      return (
                        <span
                          // biome-ignore lint/suspicious/noArrayIndexKey: fixed 10-cell monochrome blue heatmap strip
                          key={idx}
                          className="notch-heat-cell"
                          data-lvl={lvl}
                        />
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="notch-task-list">
              {filteredRows.map((w) => {
                const home = homeOf(w.homeId);
                const agent = w.agent ? agentOf(home, w.agent) : null;
                const what = saidText(t, w, (iso) => clock(iso, i18n.language, new Date(now)));
                const started = w.startedAt ? Date.parse(w.startedAt) : Number.NaN;
                const who = agent?.name || t("desktop.notch.someAgent");
                const title =
                  w.use === "computer"
                    ? t("desktop.notch.usingComputer", { agent: who })
                    : w.browser
                      ? t("desktop.notch.inBrowser", { agent: who })
                      : w.use === "browser"
                        ? t("desktop.notch.usingBrowser", { agent: who })
                        : agent
                          ? agent.name
                          : what;
                const detail = [
                  w.use === "computer" ? t("desktop.notch.computerHint") : null,
                  w.where,
                  w.command,
                  agent && what !== title ? what : null,
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <div key={w.key} className="notch-task-row-wrap">
                    <button
                      type="button"
                      className="notch-task-row dynamic-island-surface-animated-row"
                      onClick={onOpenApp}
                    >
                      <span className="notch-task-avatar" aria-hidden="true">
                        {agent ? (
                          <AgentFace agent={agent} size="sm" state={isPaused ? "waiting" : "writing"} />
                        ) : (
                          <BrandFace size="sm" />
                        )}
                      </span>
                      <span className="notch-task-copy">
                        <strong>{title}</strong>
                        {detail && <small>{detail}</small>}
                      </span>
                      {!w.macDesktop && Number.isFinite(started) && (
                        <time className="notch-task-clock">{elapsedClock(now - started)}</time>
                      )}
                    </button>
                    {w.macDesktop && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon="stop"
                        iconOnly
                        className="notch-task-stop ac-btn--danger"
                        aria-label={t("desktop.notch.stop")}
                        onClick={() => {
                          onAct();
                          void store.request(w.homeId, { type: "desktop.stop" }).catch(() => {});
                        }}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function DoneBento({ home, done, onOpenApp }: { home: Home | undefined; done: DoneWork; onOpenApp: () => void }) {
  const { t, i18n } = useTranslation();
  const agent = agentOf(home, done.work.agent ?? { id: "", name: t("desktop.notch.someAgent") });
  const what = saidText(t, done.work, (iso) => clock(iso, i18n.language, new Date()));
  const titleParts = splitAgentTitle(t("desktop.notch.done", { agent: "\u0000" }));
  return (
    <article className="notch-body">
      <div className="notch-bento">
        <div className="notch-hero-head">
          <span className="notch-hero-avatar">
            <AgentFace agent={agent} size="sm" expression="happy" />
          </span>
          <div className="notch-hero-title">
            <span className="notch-hero-name">
              {titleParts.before ? `${titleParts.before} ${agent.name}` : agent.name}
            </span>
            {titleParts.after && <span className="notch-hero-status">{titleParts.after}</span>}
          </div>
          <div className="notch-hero-meta">
            <span className="dynamic-island-surface-status-badge dynamic-island-surface-working-badge">
              <Icon name="check" size={14} className="dynamic-island-surface-status-badge-icon" />
              <span>{elapsedClock(done.ms)}</span>
            </span>
          </div>
        </div>
        {what && <p className="notch-hero-body">{what}</p>}
      </div>
      <div className="notch-actions">
        <Button size="sm" variant="primary" icon="arrowRight" onClick={onOpenApp}>
          {t("desktop.notch.openApp")}
        </Button>
      </div>
    </article>
  );
}

function IdleBento({ homes, onAct, onOpenMainApp }: { homes: Home[]; onAct: () => void; onOpenMainApp: () => void }) {
  const { t } = useTranslation();
  const store = useStore();
  const toast = useToast();
  const [pending, run] = usePending<"resume">();
  const paused = homes.some((h) => h.status?.paused.paused);
  const online = homes.some((h) => h.status?.connection === "online");
  const connecting = homes.some((h) => h.status?.connection === "connecting");
  const statusLabel = paused
    ? t("desktop.status.paused")
    : online
      ? t("desktop.status.connected")
      : connecting
        ? t("desktop.status.connecting")
        : homes.length === 0
          ? t("desktop.tray.waitingConnection")
          : t("desktop.status.offline");
  const workspaceSummary =
    homes.length === 1
      ? homes[0]?.status?.org?.name || t("desktop.orgCount", { count: 1 })
      : homes.length > 1
        ? t("desktop.orgCount", { count: homes.length })
        : t("desktop.notch.here");

  const resume = () => {
    onAct();
    void run("resume", () =>
      store.requestAll({ type: "resume" }).catch(() => toast(t("desktop.common.error"), "alert")),
    );
  };

  return (
    <div className="notch-body">
      <div className="notch-bento-grid">
        <div className="notch-bento notch-bento-card">
          <div className="notch-idle-brand">
            <span className="notch-idle-badge" aria-hidden="true">
              <Icon name="computerMac" size={14} />
            </span>
            <div>
              <strong className="notch-idle-title">{t("desktop.tray.calmTitle")}</strong>
              <p className="notch-kpi-sub">{t("desktop.tray.calmBody")}</p>
            </div>
          </div>
        </div>
        <div className="notch-bento notch-bento-card">
          <div className="notch-env-card-top">
            <span className="notch-kpi-eyebrow">{t("desktop.notch.environment")}</span>
            <strong className="notch-env-title">{statusLabel}</strong>
          </div>
          {paused ? (
            <Button
              size="sm"
              variant="primary"
              icon="play"
              disabled={pending === "resume"}
              loading={pending === "resume"}
              onClick={resume}
            >
              {t("desktop.notch.resume")}
            </Button>
          ) : (
            <>
              <div className="notch-env-stat">
                <span>{t("desktop.notch.workspaces")}</span>
                <strong>{`${homes.filter((h) => h.status?.connection === "online").length}/${homes.length}`}</strong>
              </div>
              <div className="notch-env-chip-row">
                <span className="notch-env-chip" aria-hidden="true">
                  <Icon name="computerMac" size={16} />
                </span>
                <div className="notch-env-chip-meta">
                  <span className="notch-env-chip-label">{workspaceSummary}</span>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
      <div className="notch-actions">
        <Button size="sm" variant="primary" icon="arrowRight" onClick={onOpenMainApp}>
          {t("desktop.notch.openApp")}
        </Button>
      </div>
    </div>
  );
}

function MessageBento({
  home,
  message,
  now,
  onHold,
  onAct,
  onDone,
}: {
  home: Home | undefined;
  message: IslandMessage;
  now: number;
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
  const when = message.at ? since(message.at, t, now) : "";
  const canReply = message.mode === "message" && !!message.channelId;
  const decidable = message.mode === "approval" && message.approval?.routine === true;
  const busy = deciding === "approving" || deciding === "refusing";

  useEffect(
    () => onHold(inputFocused || text.trim().length > 0 || sending === "sending" || busy),
    [inputFocused, text, sending, busy, onHold],
  );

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

  const send = (e: FormEvent) => {
    e.preventDefault();
    const words = text.trim();
    if (!words || sending === "sending") return;
    onAct();
    setSending("sending");
    host
      .islandReply(message, words)
      .then(() => {
        setText("");
        setSending("sent");
        setTimeout(onDone, SENT_MS);
      })
      .catch(() => setSending("failed"));
  };

  const open = () => {
    onAct();
    void host.islandOpen(message).catch(() => {});
    onDone();
  };

  const said = message.approval?.title || message.text;

  return (
    <article className="notch-body">
      <div className="notch-bento">
        <div className="notch-hero-head">
          <span className="notch-hero-avatar">
            <AgentFace agent={agent} size="sm" expression={message.mode === "message" ? "happy" : undefined} />
          </span>
          <div className="notch-hero-title">
            <span className="notch-hero-name">
              {titleParts.before ? `${titleParts.before} ${agent.name}` : agent.name}
            </span>
            {titleParts.after && <span className="notch-hero-status">{titleParts.after}</span>}
          </div>
          <div className="notch-hero-meta">
            <span className={`dynamic-island-surface-status-badge ${badgeClassFor(message.mode)}`}>
              {t(`desktop.notch.badge.${message.mode}`)}
            </span>
            {when && (
              <time className="notch-hero-time" dateTime={message.at}>
                {when}
              </time>
            )}
          </div>
        </div>
        {said && <p className="notch-hero-body">{said}</p>}
      </div>

      {canReply && (
        <form className="notch-reply" onSubmit={send}>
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
          <Button
            type="submit"
            size="sm"
            variant="primary"
            className="notch-reply-send"
            icon={sending === "sent" ? "check" : "arrowUp"}
            iconOnly
            aria-label={t("desktop.notch.send")}
            loading={sending === "sending"}
            disabled={!text.trim() || sending === "sent"}
          />
        </form>
      )}
      {sending === "failed" && <p className="notch-action-error">{t("desktop.notch.sendFailed")}</p>}
      {sending === "sent" && <p className="notch-note notch-note--ok">{t("desktop.notch.sent")}</p>}

      <div className="notch-actions">
        {deciding === "failed" ? (
          <p className="notch-action-error">{t("desktop.notch.decideFailed")}</p>
        ) : deciding === "approved" || deciding === "refused" ? (
          <p className="notch-actions-meta notch-note notch-note--ok">
            {t(deciding === "approved" ? "desktop.notch.approved" : "desktop.notch.refused")}
          </p>
        ) : deciding === "skipped" ? (
          <p className="notch-actions-meta notch-note">{t("desktop.notch.seeInChat")}</p>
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
            <Button size="sm" onClick={open}>
              {t("desktop.notch.openChat")}
            </Button>
            <Button size="sm" disabled={busy} loading={deciding === "refusing"} onClick={() => decide(false)}>
              {t("desktop.notch.refuse")}
            </Button>
            <Button
              size="sm"
              className="notch-btn-approve"
              icon="check"
              disabled={busy}
              loading={deciding === "approving"}
              onClick={() => decide(true)}
            >
              {t("desktop.notch.approve")}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              onClick={() => {
                onAct();
                onDone();
              }}
            >
              {t("desktop.notch.dismiss")}
            </Button>
            <Button size="sm" variant={message.mode === "failed" ? undefined : "primary"} icon="message" onClick={open}>
              {t("desktop.notch.openChat")}
            </Button>
          </>
        )}
      </div>
    </article>
  );
}

function buildPresentation(
  homes: Home[],
  state: NotchState,
  message: IslandMessage | null,
  done: DoneWork | null,
  t: (key: string, opts?: Record<string, unknown>) => string,
): Presentation {
  const usingComputer = state.work.some((w) => w.use === "computer");

  if (state.kind === "needs" && state.help.length > 0) {
    const first = state.help[0];
    const home = first ? homes.find((h) => h.homeId === first.homeId) : undefined;
    const agent = first
      ? agentOf(home, { id: first.agentId, name: t("desktop.notch.someAgent") })
      : { id: "", name: t("desktop.notch.someAgent") };
    return {
      mode: "takeover",
      status: {
        faces: [agent],
        name: agent.name,
        badge: "takeover",
        label: t("desktop.notch.badge.takeover"),
      },
      message: null,
      done: null,
      state,
      usingComputer,
    };
  }

  if (message) {
    const home = homes.find((h) => h.status?.org?.id === message.orgId);
    const known = message.agent?.name ? message.agent : null;
    const agent = known
      ? { ...agentOf(home, known), ...(known.look ? { look: known.look } : {}) }
      : { id: "", name: t("desktop.notch.someAgent") };
    const badge = message.mode;
    return {
      mode: badge,
      status: {
        faces: [agent],
        name: agent.name,
        badge,
        label: t(`desktop.notch.badge.${badge}`),
      },
      message,
      done: null,
      state,
      usingComputer,
    };
  }

  if (state.work.length > 0) {
    const seen = new Map<string, AgentIdentity>();
    for (const w of state.work) {
      if (w.agent && !seen.has(w.agent.id)) {
        seen.set(
          w.agent.id,
          agentOf(
            homes.find((h) => h.homeId === w.homeId),
            w.agent,
          ),
        );
      }
    }
    const faces = [...seen.values()].slice(0, 3);
    const isPaused = state.kind === "paused";
    return {
      mode: isPaused ? "paused" : "working",
      status: {
        faces,
        name: faces.length === 1 ? (faces[0]?.name ?? null) : null,
        badge: isPaused ? "paused" : "working",
        label: isPaused ? t("desktop.status.paused") : t("desktop.notch.badge.working"),
      },
      message: null,
      done: null,
      state,
      usingComputer,
    };
  }

  if (done) {
    const home = homes.find((h) => h.homeId === done.work.homeId);
    const agent = agentOf(home, done.work.agent ?? { id: "", name: t("desktop.notch.someAgent") });
    return {
      mode: "done",
      status: {
        faces: [agent],
        name: agent.name,
        badge: "done",
        label: elapsedClock(done.ms),
      },
      message: null,
      done,
      state,
      usingComputer: false,
    };
  }

  return {
    mode: "idle",
    status: null,
    message: null,
    done: null,
    state,
    usingComputer: false,
  };
}

function isCriticalMessage(message: IslandMessage | null): boolean {
  return message !== null && (message.mode === "approval" || message.mode === "question" || message.mode === "failed");
}

function sameCompactLayout(a: Presentation, b: Presentation): boolean {
  if (a.mode !== b.mode) return false;
  if (a.status === b.status) return true;
  if (!a.status || !b.status) return false;
  return (
    a.status.badge === b.status.badge &&
    a.status.name === b.status.name &&
    a.status.label === b.status.label &&
    a.status.faces.length === b.status.faces.length
  );
}

function splitAgentTitle(template: string): { before: string; after: string } {
  const [before = "", after = ""] = template.split("\u0000");
  return { before: before.trim(), after: after.trim() };
}

function sameNotch(a: NotchInfo | null, b: NotchInfo | null): boolean {
  return a === b || (!!a && !!b && a.width === b.width && a.height === b.height);
}

function isTextField(target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
}

let measurer: CanvasRenderingContext2D | null | undefined;
/** A line's width in the island's 13 px semibold, matching the lab's badge and name measurement. */
function textWidth(text: string): number {
  if (measurer === undefined) {
    measurer = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    if (measurer) measurer.font = `600 13px ${getComputedStyle(document.body).fontFamily || "system-ui"}`;
  }
  return measurer ? measurer.measureText(text).width : text.length * 7.5;
}

/** The closed island's width for a status (`compactStatusGeometry` in the lab) around this Mac's notch. */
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
