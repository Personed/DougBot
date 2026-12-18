/**
 * BotVivo: a TALOS of the avatar kit (talos-avatares.js) as a React component. Written to sit next to
 * BotFace.tsx in packages/ui/src/components: the same box (`.ac-bot`) and the same `bot` it already receives.
 *
 * BotFace draws the identity's SVG: still, any size, no WebGL. BotVivo mounts the kit on the same box: the body has
 * volume and a material (glass, plush or flat) and it moves; the face is the brand's. Where WebGL2 is missing the
 * kit falls back to the flat material by itself.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FIGURA_DA_FORMA, opcoesDoBot } from "../brand/bot-options";
import type { TALOSOpcoes } from "../brand/talos-avatar.js";
import {
  type AvatarVivo,
  type EstadoDoKit,
  type FundoDoKit,
  type MaterialDoKit,
  montarAvatar,
  type OpcoesDoAvatar,
} from "../brand/talos-avatares.js";
import { cx } from "../cx";
import { onSight, type Sight, sight } from "../sight";
import { BotFace } from "./BotFace";
import { BotPortrait } from "./BotPortrait";
import { type BotTier, joinBotBudget } from "./bot-budget";

export { FIGURA_DA_FORMA, opcoesDoBot };

const IDLE_MOUNTS_PER_FRAME = 1;
/** Only the page's first faces wait this long (the first screen settles first); every later one starts next frame. */
const IDLE_MOUNT_DELAY_MS = 450;
const idleMountQueue: (() => void)[] = [];
let idleMountFrame = 0;
let idleMountTimer: ReturnType<typeof setTimeout> | null = null;
let idleMountsWarm = false;

function flushIdleMounts() {
  idleMountFrame = 0;
  idleMountsWarm = true;
  let mounted = 0;
  while (mounted < IDLE_MOUNTS_PER_FRAME && idleMountQueue.length > 0) {
    const fn = idleMountQueue.shift();
    if (!fn) continue;
    fn();
    mounted += 1;
  }
  if (idleMountQueue.length > 0 && typeof requestAnimationFrame !== "undefined") {
    idleMountFrame = requestAnimationFrame(flushIdleMounts);
  }
}

/** Staggers idle avatar mounts across animation frames so initial paint and input stay responsive. */
function scheduleBotMount(fn: () => void): () => void {
  if (typeof requestAnimationFrame === "undefined") {
    fn();
    return () => {};
  }
  idleMountQueue.push(fn);
  if (idleMountsWarm && !idleMountFrame) {
    idleMountFrame = requestAnimationFrame(flushIdleMounts);
  } else if (!idleMountFrame && idleMountTimer === null) {
    idleMountTimer = setTimeout(() => {
      idleMountTimer = null;
      if (idleMountQueue.length > 0 && !idleMountFrame) {
        idleMountFrame = requestAnimationFrame(flushIdleMounts);
      }
    }, IDLE_MOUNT_DELAY_MS);
  }
  return () => {
    const idx = idleMountQueue.indexOf(fn);
    if (idx !== -1) idleMountQueue.splice(idx, 1);
    if (idleMountQueue.length === 0 && idleMountTimer !== null) {
      clearTimeout(idleMountTimer);
      idleMountTimer = null;
    }
  };
}

const ACTIVE_MOUNTS_PER_FRAME = 1;
const activeMountQueue: (() => void)[] = [];
let activeMountFrame = 0;

function flushActiveMounts() {
  activeMountFrame = 0;
  let mounted = 0;
  while (mounted < ACTIVE_MOUNTS_PER_FRAME && activeMountQueue.length > 0) {
    const fn = activeMountQueue.shift();
    if (!fn) continue;
    fn();
    mounted += 1;
  }
  if (activeMountQueue.length > 0 && typeof requestAnimationFrame !== "undefined") {
    activeMountFrame = requestAnimationFrame(flushActiveMounts);
  }
}

/** Staggers active-state avatar mounts across consecutive frames so simultaneous runs don't bake multiple 3D volumes in one frame. */
export function scheduleActiveBotMount(fn: () => void): () => void {
  if (typeof requestAnimationFrame === "undefined") {
    fn();
    return () => {};
  }
  activeMountQueue.push(fn);
  if (!activeMountFrame) activeMountFrame = requestAnimationFrame(flushActiveMounts);
  return () => {
    const idx = activeMountQueue.indexOf(fn);
    if (idx !== -1) activeMountQueue.splice(idx, 1);
    if (activeMountQueue.length === 0 && activeMountFrame) {
      cancelAnimationFrame(activeMountFrame);
      activeMountFrame = 0;
    }
  };
}

/**
 * Returns whether a mounted `BotVivo` should pause its loop for the current `sight` state (ADR 0228): while
 * `present` it keeps running, when `idle` only `pensando`/`trabalhando` bots keep moving, and when `away` or `hidden`
 * every bot pauses without unmounting its WebGL/Canvas instance.
 */
export function botVivoPaused(estado: EstadoDoKit, currentSight: Sight): boolean {
  if (currentSight === "present") return false;
  if (currentSight === "idle") return estado !== "pensando" && estado !== "trabalhando";
  return true;
}

export interface BotVivoProps {
  /** Who it is: `botDoAgente(...)` from brand/talos-time.ts, the same value BotFace takes. */
  bot: TALOSOpcoes;
  estado?: EstadoDoKit;
  material?: MaterialDoKit;
  /** The form the bot had in the SVG drawer, instead of its figure. */
  classico?: boolean;
  /**
   * The eyes follow the pointer, as on the kit's board. Left out: they do while the face is alive in glass (the page's
   * budget, `bot-budget.ts`), never on a flat or still one.
   */
  seguir?: boolean;
  /** The ground behind it, when the caller knows it. Left out: the kit reads the first solid background behind. */
  fundo?: FundoDoKit;
  /**
   * `true`: a still portrait, whatever the budget. `false`: alive, whatever the budget (a hero). Left out: the page's
   * budget decides (docs/adr/doug-0083-bot-alive.md): alive in glass, alive and flat, or still past the count.
   */
  parado?: boolean;
  /** Its claim on glass when the page is full of faces: a face at work above one at rest, a large one above a small. */
  prioridade?: number;
  /** Size hint (in px) for still `<BotFace>` fallback rendering. */
  guess?: number;
  className?: string;
}

export function BotVivo({
  bot,
  estado = "ok",
  material = "vidro",
  classico,
  seguir,
  fundo,
  parado,
  prioridade = 0,
  guess = 36,
  className,
}: BotVivoProps) {
  const box = useRef<HTMLSpanElement>(null);
  const stage = useRef<HTMLSpanElement>(null);
  const vivo = useRef<AvatarVivo | null>(null);
  // The budget's word for this face; a face told what to be (`parado` given) stays out of it.
  const [tier, setTier] = useState<BotTier>(parado === undefined ? "parado" : parado ? "parado" : "vidro");
  const counted = parado === undefined;
  const [tierSettled, setTierSettled] = useState(!counted);
  const budget = useRef<ReturnType<typeof joinBotBudget> | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the priority follows below without leaving the count
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !counted) return;
    const joined = joinBotBudget(el, prioridade, (nextTier) => {
      setTier(nextTier);
      setTierSettled(true);
    });
    budget.current = joined;
    setTier(joined.tier);
    setTierSettled(true);
    return () => {
      budget.current = null;
      joined.stop();
    };
  }, [counted]);
  useEffect(() => {
    budget.current?.setPriority(prioridade);
  }, [prioridade]);
  const now: BotTier = counted ? tier : parado ? "parado" : "vidro";
  const still = now === "parado";
  const isTestAct = Boolean((globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT);
  const deferIdle = counted && (estado === "ok" || estado === "dormindo") && !isTestAct;
  const [idleReady, setIdleReady] = useState(false);
  const [activeReady, setActiveReady] = useState(isTestAct);
  useEffect(() => {
    if (still || !deferIdle || idleReady) return;
    return scheduleBotMount(() => setIdleReady(true));
  }, [still, deferIdle, idleReady]);
  useEffect(() => {
    if (still || deferIdle || activeReady) return;
    return scheduleActiveBotMount(() => setActiveReady(true));
  }, [still, deferIdle, activeReady]);
  const live = !still && (deferIdle ? idleReady : activeReady);
  const [currentSight, setCurrentSight] = useState<Sight>(sight);
  // Read again as the subscription starts: a change between the render and this effect has no one to hear it, and the
  // bot would keep moving while nobody looks (scripts/verify-invariants.ts, the sight subscribers).
  useEffect(() => {
    setCurrentSight(sight());
    return onSight(setCurrentSight);
  }, []);
  const sightPaused = botVivoPaused(estado, currentSight);
  const isDesktop = typeof document !== "undefined" && Boolean(document.documentElement.dataset.desktop);
  // Who it is is said by the face around it (`Avatar`'s label), once: the drawing itself is decoration.
  const opcoes: OpcoesDoAvatar = {
    ...opcoesDoBot(bot, classico),
    estado,
    // The budget's flat tier wins over the look's material (frames before looks); else the look's, else the caller's.
    material: now === "chapado" ? "chapado" : (bot.materialDoKit ?? material),
    seguir: !isDesktop && !sightPaused && (seguir ?? now === "vidro"),
    fundo,
    parado: still || sightPaused,
    rotulo: "",
  };
  const atuais = useRef(opcoes);
  atuais.current = opcoes;
  // Before the browser paints: the kit takes the box's size and draws its first frame at once, so the face never
  // shows an empty box between the still one and the living one.
  useLayoutEffect(() => {
    if (!live) return;
    const el = stage.current;
    if (!el) return;
    const avatar = montarAvatar(el, atuais.current);
    vivo.current = avatar;
    return () => {
      vivo.current = null;
      avatar.destruir();
    };
  }, [live]);
  const chave = JSON.stringify(opcoes);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is everything that is drawn
  useEffect(() => {
    if (live) vivo.current?.atualizar(atuais.current);
  }, [chave, live]);
  return (
    <span
      ref={box}
      className={cx("ac-bot", "ac-bot--vivo", className)}
      data-estado={estado}
      data-vivo={still ? undefined : now}
    >
      {!live ? (
        // Still past the page's living faces (or told so): the kit's picture of it in its material. Waiting for budget
        // assignment or to come alive: light SVG (`BotFace`) so transient mounts never trigger wasted offscreen bakes.
        still && tierSettled ? (
          <BotPortrait bot={bot} estado={estado} guess={guess} />
        ) : (
          <BotFace bot={bot} estado={estado === "pensando" ? "trabalhando" : estado} guess={guess} />
        )
      ) : (
        <span ref={stage} style={{ display: "block", position: "relative", width: "100%", height: "100%" }} />
      )}
    </span>
  );
}
