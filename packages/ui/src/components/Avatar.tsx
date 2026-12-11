import {
  type ComponentProps,
  type CSSProperties,
  type HTMLAttributes,
  lazy,
  type Ref,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Expression } from "../agent/engine.js";
import { addLiveAgent, drawLive, type LiveAgent, wakeLiveAgents } from "../agent/live";
import { PIXEL_ART } from "../brand/doug";
import TALOS, { type TALOSEstado } from "../brand/talos-avatar.js";
import type { EstadoDoKit } from "../brand/talos-avatares.js";
import { type AgenteParaBot, botDoAgente, corDoBot } from "../brand/talos-time";
import { cx } from "../cx";
import { useDocumentFundo } from "../hooks/useDocumentFundo";
import { initialsOf } from "../names";
import { recipeOfUrl } from "../person/engine.js";
import { canDrawPortraits, PersonPortrait } from "../person/PersonPortrait";
import { type AgentAppearance, appearanceStyle, pickedLook } from "./AgentLook";
import { breathPhase, markLoaded, watchAvatarMotion } from "./avatar-motion";
import { BotFace } from "./BotFace";
import { BotPortrait } from "./BotPortrait";
import { DougLogoImage } from "./Logo";
import { type BadgePresence, PresenceBadge } from "./PresenceBadge";

/*
 * The avatar kit's living bots (WebGL bodies, about 260 kB) load beside the app's first paint, not inside it. Until
 * they are in, a bot is the still face it starts from (BotFace), in the same box, so nothing moves when it swaps.
 */
const BotVivo = lazy(() => import("./BotVivo").then((m) => ({ default: m.BotVivo })));

/**
 * A resting face comes alive at the page's first quiet moment, and every face mounted after that (a conversation
 * opened again, a list scrolled) at once: a fixed wait on each mount had every face of a conversation switch pop from
 * still to alive a second and a half later.
 */
let vivoWarm = false;
const VIVO_IDLE_MS = 600;

function whenIdle(run: () => void): () => void {
  const w = globalThis as {
    requestIdleCallback?: (cb: () => void, opts: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  if (typeof w.requestIdleCallback === "function") {
    const id = w.requestIdleCallback(run, { timeout: VIVO_IDLE_MS });
    return () => w.cancelIdleCallback?.(id);
  }
  const id = setTimeout(run, 0);
  return () => clearTimeout(id);
}

function isMacDesktop(): boolean {
  return typeof document !== "undefined" && Boolean(document.documentElement.dataset.desktop);
}
function isCpuDesktopRenderer(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.desktopRenderer === "cpu";
}
let hardwareWebGL2: boolean | undefined;
/** Cached check for hardware WebGL2 acceleration; software rasterizers (SwiftShader/llvmpipe) stay on static BotFace. */
function hasHardwareWebGL2(): boolean {
  if (hardwareWebGL2 !== undefined) return hardwareWebGL2;
  try {
    if (typeof document === "undefined") {
      hardwareWebGL2 = false;
      return false;
    }
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const gl = canvas.getContext("webgl2", { failIfMajorPerformanceCaveat: true }) as WebGL2RenderingContext | null;
    if (!gl) {
      hardwareWebGL2 = false;
      return false;
    }
    const dbg = gl.getExtension("WEBGL_debug_renderer_info");
    const raw = String((dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "") || gl.getParameter(gl.RENDERER) || "");
    const software = /swiftshader|llvmpipe|softpipe|software rasterizer|subzero|basic render driver/i.test(raw);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    hardwareWebGL2 = !software;
  } catch {
    hardwareWebGL2 = false;
  }
  return hardwareWebGL2;
}
function BotVivoWithFundo(props: Omit<ComponentProps<typeof BotVivo>, "fundo">) {
  const fundo = useDocumentFundo();
  return <BotVivo {...props} fundo={fundo} />;
}

export type AvatarKind = "person" | "agent";

/**
 * The agent symbol's state: `idle` blinks now and then, `thinking` looks
 * around (with a halo), `writing` has dash eyes (with a halo), `waiting`
 * looks up at you (waiting on a person's decision, no halo). The halo shows
 * only without the tile (`xs`, `xl`): in a tile the moving face says it. `sleeping` has closed eyes and a pixel zz
 * (paused until its plan or budget is back, no halo).
 */
export type AgentState = "idle" | "thinking" | "writing" | "waiting" | "sleeping";

export interface AvatarProps extends HTMLAttributes<HTMLSpanElement> {
  kind?: AvatarKind;
  /** Display name; initials are derived from it unless `initials` is given. */
  name: string;
  initials?: string;
  /** 18 (receipts), 24, 36 (default), 56 or 112px (the customizer preview). */
  size?: "xs" | "sm" | "md" | "lg" | "xl";
  imageUrl?: string | null;
  /** Agent is executing: the halo (same as `state="thinking"` unless `state` says otherwise). */
  running?: boolean;
  /** The living agent symbol's state (agents only). */
  state?: AgentState;
  /** The agent's look: color, eyes and an accessory (agents only). */
  appearance?: AgentAppearance;
  /**
   * The presence badge on the corner (ADR 0084): a person's (online, away, busy, hidden to themselves, offline) or
   * an agent's, from its work. Null or left out: none.
   */
  presence?: BadgePresence | null;
  /** The presence in words, on hover over the badge ("Ocupado"). */
  presenceLabel?: string;
  /** Set when no visible name is next to the avatar: exposes `name` to screen readers. */
  labelled?: boolean;
  /** A held expression (agents only), e.g. "happy" for a moment of joy. */
  expression?: Expression;
  /** Agents only: plays the face started by `playAgentReaction(reactionKey, …)` (a message id). */
  reactionKey?: string;
  /**
   * The tile: a rounded square with a hairline, the
   * agent standing in its own pixel sky. On by default; off for the 18px
   * receipts (`xs`) and the 112px hero (`xl`), where the agent stands on the
   * page's own sky.
   */
  framed?: boolean;
  /**
   * TALOS (IDENTIDADE.md): an agent is its bot, drawn by code. Who it is (name, handle, role) picks the bot
   * (`brand/talos-time.ts`); left out, the name alone does.
   */
  who?: AgenteParaBot;
  /**
   * The bot's state, when the caller knows it better than `state` and `presence`: a run's (`pensando` while it thinks,
   * `trabalhando` at work, `pedindo` waiting on a person) or a reply that just ended (`terminou`). The kit draws each;
   * the SVG drawer, which has no `pensando`, draws it as `trabalhando`.
   */
  estado?: EstadoDoKit;
  /**
   * `true`: a still portrait whatever the page's budget; `false`: alive whatever it (a hero). Left out: alive, as the
   * page's budget allows (docs/adr/doug-0083-bot-alive.md).
   */
  parado?: boolean;
  /**
   * The Doug as its official logo (the green piece it peeks from). Off, it is drawn whole as the other agents are: where
   * the faces are round and alone (the rail, the owner, 24 November 2026: "o Doug cortou, tá ficando quadrado").
   */
  logo?: boolean;
}

/** The size each class draws at before the face measures itself. */
const GUESS = { xs: 18, sm: 24, md: 36, lg: 56, xl: 112 } as const;

/**
 * The bot's state from the agent's: at work (thinking or writing, or busy) it works, waiting on a person it asks,
 * asleep or with no AI or out of office it sleeps, else it is available (IDENTIDADE.md §7).
 */
export function botEstado(state: AgentState, presence: BadgePresence | null | undefined): TALOSEstado {
  if (state === "thinking" || state === "writing") return "trabalhando";
  if (state === "waiting") return "pedindo";
  if (state === "sleeping") return "dormindo";
  if (presence === "busy" || presence === "working") return "trabalhando";
  if (presence === "waiting") return "pedindo";
  if (presence === "offline" || presence === "out") return "dormindo";
  return "ok";
}

/** A steady number per name, so agents next to each other move out of step. */
const seedOf = (name: string) => {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
  return (Math.abs(h) % 1000) / 100;
};

/**
 * The agent itself, drawn by the agent engine on a canvas a bit larger than
 * the box (accessories reach past the body), in the shared live loop.
 */
function AgentBody({
  appearance,
  state,
  expression,
  name,
  reactionKey,
  framed,
}: {
  appearance: AgentAppearance | undefined;
  state: AgentState;
  expression: Expression | undefined;
  name: string;
  reactionKey?: string;
  framed: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const look = useRef<ReturnType<LiveAgent["look"]>>({ state, seed: 0 });
  look.current = {
    color: appearance?.color,
    eyes: appearance?.eyes,
    accessory: appearance?.accessory && appearance.accessory !== "none" ? appearance.accessory : undefined,
    state,
    expression,
    seed: seedOf(name),
    reactionKey,
    framed,
  };
  const live = useRef<LiveAgent | null>(null);
  useLayoutEffect(() => {
    // The box is the canvas's parent: a parent's ref is not attached yet when a child's layout effect runs.
    const el = canvas.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    live.current = { canvas: el, box: host, look: () => look.current };
    const stop = addLiveAgent(live.current);
    return () => {
      live.current = null;
      stop();
    };
  }, []);
  // The loop stands still with reduced motion: a new look (or face) is drawn at once.
  const { color, eyes, accessory } = look.current;
  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw when what is drawn changes
  useLayoutEffect(() => {
    if (live.current) {
      drawLive(live.current, typeof performance === "object" ? performance.now() / 1000 : 0);
      wakeLiveAgents();
    }
  }, [color, eyes, accessory, state, expression, framed]);
  return <canvas className="ac-avatar__canvas" ref={canvas} />;
}

/** An agent's monogram: the first letter of its name (a digit or symbol when the name starts with one). */
export function agentMonogram(name: string): string {
  const first = [...name.trim()][0];
  return first ? first.toLocaleUpperCase() : "?";
}

/** The bot's own shell (IDENTIDADE.md §6), as a clip for a photo: a photo takes the same shape as the drawn bot. */
function shellOf(bot: ReturnType<typeof botDoAgente>): string {
  if (bot.bot === "doug") return TALOS.QUADRO;
  const forma = bot.bot ? TALOS.TIME[bot.bot].forma : bot.forma;
  return TALOS.CORPOS[(forma === "cabeca" ? "squircle" : forma) ?? "squircle"];
}

/**
 * An agent's photo, sent by a person: cut to its bot's shape, its state laid over it as the bot shows it (asleep: dim;
 * asking: the white seal on the corner; at work: a ring in its color). It falls back to the drawn bot if it fails.
 */
function BotPhoto({
  url,
  bot,
  estado,
  onFail,
}: {
  url: string;
  bot: ReturnType<typeof botDoAgente>;
  estado: TALOSEstado;
  onFail: () => void;
}) {
  const id = `p${useId().replace(/[^a-zA-Z0-9]/g, "")}`;
  return (
    <span className="ac-bot ac-bot--photo" data-estado={estado}>
      <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: "absolute" }}>
        <clipPath id={id} clipPathUnits="objectBoundingBox">
          <path d={shellOf(bot)} transform="scale(0.008333333)" />
        </clipPath>
      </svg>
      <img
        ref={markLoaded}
        src={url}
        alt=""
        style={{ clipPath: `url(#${id})` }}
        onLoad={loaded}
        onError={onFail}
        draggable={false}
      />
    </span>
  );
}

/** A photo fades in over its placeholder once decoded (`.ac-avatar img[data-loaded]`, doug-0084). */
const loaded = (e: { currentTarget: HTMLImageElement }) => e.currentTarget.setAttribute("data-loaded", "");

/**
 * One face for everyone. People show their photo, their pixel portrait or initials in a tile, with an optional
 * presence badge on the corner. Agents are their TALOS (IDENTIDADE.md): a glass piece drawn by code, its form
 * from its trade, its eyes saying its state; the Doug is a bot's head in a piece of green glass. An agent with a
 * photo shows it cut to its bot's shape. With the pixel art on (`PIXEL_ART`), agents are the pixel symbol from the
 * agent engine instead.
 */
export function Avatar({
  kind = "person",
  name,
  initials,
  size = "md",
  imageUrl,
  running,
  state,
  appearance,
  presence,
  presenceLabel,
  labelled,
  expression,
  reactionKey,
  framed,
  who,
  estado,
  parado,
  logo = true,
  className,
  style,
  ref,
  ...rest
}: AvatarProps & { ref?: Ref<HTMLSpanElement> }) {
  const agent = kind === "agent";
  const bot = agent && !PIXEL_ART;
  const tile = !bot && (framed ?? (size !== "xs" && size !== "xl"));
  const a11y = labelled ? ({ role: "img", "aria-label": name } as const) : ({ "aria-hidden": true } as const);
  const mood: AgentState = state ?? (running ? "thinking" : "idle");
  // Who it is and the look picked for it (a look with a form or a figure draws as picked; its material holds always).
  const picked = pickedLook(appearance) ? appearance : appearance?.material ? { material: appearance.material } : null;
  const key = `${who?.name ?? name}|${who?.handle ?? ""}|${who?.role ?? ""}|${who?.builtin ?? ""}|${
    picked
      ? `${picked.shape ?? ""}/${picked.figure ?? ""}/${picked.color ?? ""}/${picked.eyes ?? ""}/${picked.accessory ?? ""}/${picked.material ?? ""}`
      : ""
  }`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key is who it is and how it looks
  const spec = useMemo(() => botDoAgente({ ...(who ?? { name }), look: picked }), [key]);
  const look: TALOSEstado = estado === "pensando" ? "trabalhando" : (estado ?? botEstado(mood, presence));
  // The avatar kit says one state more than the SVG drawer: thinking is its own (eyes up and to the side).
  const vivo: EstadoDoKit = estado ?? (mood === "thinking" ? "pensando" : look);
  // Alive everywhere it shows (docs/adr/doug-0083-bot-alive.md); when the page holds more faces than glass allows, a
  // face at work keeps the glass first, then the larger ones.
  const prioridade =
    (vivo === "ok" || vivo === "dormindo" ? 0 : 4) + (size === "lg" || size === "xl" ? 2 : size === "xs" ? 0 : 1);
  // Where a face may not move (the desktop app at rest, a processor-drawn screen) it stands still in its material, the
  // kit's picture of it (`BotPortrait`); the SVG only where the kit can't draw at all or the face is a dot of text.
  const svgOnly = !bot || size === "xs" || !canDrawPortraits();
  const stillOnly =
    !svgOnly &&
    parado !== false &&
    (isCpuDesktopRenderer() || (isMacDesktop() && (vivo === "ok" || vivo === "dormindo")) || !hasHardwareWebGL2());
  const staticFallback = svgOnly || stillOnly;
  const isTestAct = Boolean((globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT);
  const deferIdleVivo = !staticFallback && !isTestAct && parado !== false && (vivo === "ok" || vivo === "dormindo");
  const [idleVivoReady, setIdleVivoReady] = useState(() => !deferIdleVivo || vivoWarm);
  useEffect(() => {
    if (idleVivoReady) return;
    if (!deferIdleVivo || vivoWarm) {
      setIdleVivoReady(true);
      return;
    }
    return whenIdle(() => {
      vivoWarm = true;
      setIdleVivoReady(true);
    });
  }, [deferIdleVivo, idleVivoReady]);
  const [photoFailed, setPhotoFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new address gets a new try
  useEffect(() => setPhotoFailed(false), [imageUrl]);
  // A person's photo that is a drawn portrait (ADR 0166) is drawn here from its recipe, crisp at this size.
  const portrait = !agent && imageUrl && canDrawPortraits() ? recipeOfUrl(imageUrl) : null;
  // A bot's loops (its breath, its work) pause while it is off screen: one shared observer, no render (doug-0084).
  const own = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const el = own.current;
    if (!bot || !el) return;
    return watchAvatarMotion(el);
  }, [bot]);
  const setRef = (el: HTMLSpanElement | null) => {
    own.current = el;
    if (typeof ref === "function") ref(el);
    else if (ref) ref.current = el;
  };
  return (
    <span
      className={cx(
        "ac-avatar",
        agent && "ac-avatar--agent",
        size !== "md" && `ac-avatar--${size}`,
        tile && "ac-avatar--framed",
        bot && "ac-avatar--bot",
        agent && mood !== "idle" && mood !== "waiting" && mood !== "sleeping" && "ac-avatar--running",
        agent && mood !== "idle" && `ac-avatar--${mood}`,
        className,
      )}
      {...a11y}
      ref={setRef}
      data-kind={kind}
      data-state={agent ? mood : undefined}
      data-estado={bot ? look : undefined}
      data-accessory={
        agent && appearance?.accessory && appearance.accessory !== "none" ? appearance.accessory : undefined
      }
      data-eyes={agent && appearance?.eyes && appearance.eyes !== "round" ? appearance.eyes : undefined}
      style={
        bot
          ? ({ "--bot-cor": corDoBot(spec), "--bot-fase": breathPhase(seedOf(name)), ...style } as CSSProperties)
          : agent
            ? { ...appearanceStyle(appearance), ...style }
            : style
      }
      {...rest}
    >
      {bot ? (
        logo && spec.bot === "doug" && !imageUrl && !canDrawPortraits() ? (
          // The Doug's own avatar is the official logo (docs/adr/doug-0055-redesign-vidro.md); where a canvas draws, the
          // kit's Doug is that same green piece, alive (docs/adr/doug-0083-bot-alive.md).
          <DougLogoImage className="ac-bot ac-bot--logo" />
        ) : imageUrl && !photoFailed ? (
          <BotPhoto url={imageUrl} bot={spec} estado={look} onFail={() => setPhotoFailed(true)} />
        ) : canDrawPortraits() && size !== "xs" && !staticFallback && idleVivoReady ? (
          <Suspense fallback={<BotFace bot={spec} estado={look} guess={GUESS[size]} />}>
            <BotVivoWithFundo bot={spec} estado={vivo} parado={parado} prioridade={prioridade} guess={GUESS[size]} />
          </Suspense>
        ) : stillOnly ? (
          <BotPortrait bot={spec} estado={vivo} guess={GUESS[size]} />
        ) : (
          <BotFace bot={spec} estado={look} guess={GUESS[size]} />
        )
      ) : agent ? (
        <AgentBody
          appearance={appearance}
          state={mood}
          expression={expression}
          name={name}
          reactionKey={reactionKey}
          framed={tile}
        />
      ) : portrait ? (
        <PersonPortrait recipe={portrait} />
      ) : imageUrl && !photoFailed ? (
        // The initials hold the place while the photo loads, and it fades in over them (doug-0084). A photo that
        // doesn't load (gone, or none behind the address) leaves the initials, never a broken image.
        <>
          <span className="ac-avatar__initials" aria-hidden="true">
            {initials ?? initialsOf(name)}
          </span>
          <img
            ref={markLoaded}
            src={imageUrl}
            alt=""
            loading="lazy"
            onLoad={loaded}
            onError={() => setPhotoFailed(true)}
          />
        </>
      ) : (
        <span className="ac-avatar__initials">{initials ?? initialsOf(name)}</span>
      )}
      {presence && (
        // Pixels of 1 px on the small faces, 1.5 px from the profile cards' 56 px up. A bot's face says its state, and
        // its dot says it to a glance across the list (TALOS, the owner's note of 2026-11-13).
        <span className="ac-avatar__badge" title={presenceLabel}>
          <PresenceBadge presence={presence} size={size === "lg" || size === "xl" ? "lg" : "sm"} />
        </span>
      )}
    </span>
  );
}

/** Overlapping avatars (channel header, invitation). A span, so it may sit in a button (a vote's option, a pill). */
export function AvatarStack({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cx("ac-avatar-stack", className)} {...rest} />;
}
