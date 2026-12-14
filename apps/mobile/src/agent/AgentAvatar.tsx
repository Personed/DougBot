import { type BotKitState, photoMoodOfState, resolveBotState } from "@talos/client/lib/bot-state";
import { bodyTones, drawAccessory, drawAgent, drawSleep, type Expression, EYE_COLOR } from "@talos/ui/agent/engine";
import { kitFaceSpec } from "@talos/ui/brand/bot-kit";
import { avatarSkyCell, avatarSkyCells, avatarSkyTones } from "@talos/ui/sky/avatar";
import { Image as MovingImage } from "expo-image";
import { memo, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Image, StyleSheet, View } from "react-native";
import { botDoAgente } from "@/brand/bots";
import { appHeaders, lastCookie } from "@/lib/auth";
import { photoSource } from "@/lib/photo";
import { serverUrl } from "@/lib/server";
import { BotVivoMobile } from "./BotVivoMobile";
import type { AgentLookInput } from "./looks";
import { type AgentMode, agentLayout, framedLayout, poseFor, STILL_T } from "./poses";
import { asCtx, compile, RecordingContext } from "./recorder";

const GAZE: Record<Gaze, { look: [number, number]; turn: [number, number] }> = {
  up: { look: [0, -0.14], turn: [0, -0.35] },
  down: { look: [0, 0.14], turn: [0, 0.35] },
};

export interface AgentAvatarProps {
  agent: AgentLookInput;
  /** Box size in points. */
  size: number;
  mode?: AgentMode;
  /**
   * Explicit avatar kit 0.3 state (`ok`, `pensando`, `trabalhando`, `pedindo`, `terminou`, `dormindo`), when the
   * caller resolved it from live runs (`botStateIn`), celebration (`terminou`), or presence.
   */
  estado?: BotKitState | undefined;
  /**
   * Whether this face may animate (subject to the shared mobile live budget, screen focus, and Reduce Motion).
   * `false` forces a still kit portrait; default `true` (docs/adr/doug-0083-bot-alive.md).
   */
  live?: boolean;
  /** The agent's name, for screen readers. */
  name?: string;
  /** Kept for callers: the bots are glass pieces of their own, never in a tile. */
  framed?: boolean;
  /** A face held for a moment (the sign-in screens, a hello): the identity's state that matches it. */
  expression?: Expression;
  /** Kept for callers (the old bodies looked up or down): TALOS's bots look up only to ask. */
  gaze?: Gaze;
  /** Away on a routine: the piece dims until it comes back. */
  bodyless?: boolean;
  /** The tile's corner (framed only). Default 30% of the side; `size / 2` inside a fully round pill. */
  radius?: number;
}

/** Up or down the screen. */
export type Gaze = "up" | "down";

/**
 * The real photo sits where the Doug's glass frame is (`QUADRO`: 10…110 of 120, corner 28), so a photo and a drawn bot
 * line up in a list and the presence badge keeps its corner.
 */
export const PHOTO_INSET = 10 / 120;
export const PHOTO_RADIUS = 28 / 120;

/** One frame of an agent as drawing commands (the engine draws, the recorder keeps the commands). */
export function agentFrame(
  agent: AgentLookInput,
  size: number,
  mode: AgentMode,
  t: number,
  seed: number,
  reduced: boolean,
  frame?: { dark: boolean },
  expression?: Expression,
  dark = frame?.dark ?? false,
  extra?: { gaze?: Gaze | undefined; bodyless?: boolean | undefined },
) {
  const accessory = agent.accessory && agent.accessory !== "none" ? agent.accessory : undefined;
  const box = frame ? framedLayout(size, Boolean(accessory)) : agentLayout(size, Boolean(accessory));
  const rec = new RecordingContext();
  if (frame) {
    // The tile's sky (`@talos/ui/sky/avatar`): a Bayer dither from the top tone to the bottom one.
    const [top, bottom] = avatarSkyTones(agent.color, frame.dark);
    const n = avatarSkyCells(size * 2);
    const cell = size / n;
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        rec.fillStyle = avatarSkyCell(x, y, n) ? bottom : top;
        rec.fillRect(x * cell, y * cell, cell, cell);
      }
  }
  // Away on a routine: the frame keeps its sky and waits for it.
  if (frame && extra?.bodyless) return compile(rec.commands);
  const base = poseFor(mode, t, seed, reduced);
  const looked = extra?.gaze ? { ...base, ...GAZE[extra.gaze] } : base;
  drawAgent(asCtx(rec), box.x, box.y, box.inner, {
    color: agent.color,
    eyes: agent.eyes,
    cells: box.cells,
    pose: expression ? { ...looked, expression, blink: false } : looked,
    after: (ctx, side, body) => {
      if (box.withAccessory && accessory) drawAccessory(ctx, side, accessory, body, t, mode === "run");
      // A sleeping agent's zz: the body's darkest tone on a light page, white on a dark one.
      if (mode === "sleep")
        drawSleep(
          ctx,
          side,
          body,
          dark ? EYE_COLOR : (bodyTones(agent.color)[0] ?? EYE_COLOR),
          // A still frame shows both z's.
          reduced || t === STILL_T ? undefined : t,
        );
    },
  });
  return compile(rec.commands);
}

/**
 * Whether this agent's face wears the peeking-corner Doug logo (false now that Doug is drawn as the avatar kit 0.3
 * Doug — green glass piece with centered black head — so his bottom-right presence corner is clear, matching the web).
 */
export function wearsDougLogo(_agent: AgentLookInput): boolean {
  return false;
}

/**
 * An agent's face on the phone (docs/adr/doug-0083-bot-alive.md): its real photo when a person gave it one, else its
 * live avatar kit 0.3 bot (`BotVivoMobile`, shared geometry & motion with web/Mac, drawn with Skia + Reanimated under
 * the shared mobile budget). The Doug is the kit's Doug (green glass piece with centered black head), and every team
 * and free agent uses the kit's figures (`flor`, `monitor-mesa`, `megafone`, `torre-xadrez`, `saco`, `chip`, …).
 */
function AgentAvatarView({
  agent,
  size,
  mode = "idle",
  estado: estadoProp,
  live = true,
  name,
  expression,
  bodyless = false,
  radius,
}: AgentAvatarProps) {
  const { t: tr } = useTranslation();
  const bot = useMemo(
    () =>
      botDoAgente({
        name: agent.name ?? name,
        handle: agent.handle,
        role: agent.role,
        builtin: agent.builtin,
        id: agent.id ?? agent.color,
        look:
          agent.shape || agent.figure || agent.material
            ? {
                shape: agent.shape,
                figure: agent.figure,
                material: agent.material,
                color: agent.color,
                eyes: agent.eyes,
                accessory: agent.accessory,
              }
            : null,
      }),
    [
      agent.name,
      name,
      agent.handle,
      agent.role,
      agent.builtin,
      agent.id,
      agent.color,
      agent.shape,
      agent.figure,
      agent.material,
      agent.eyes,
      agent.accessory,
    ],
  );
  const spec = useMemo(() => kitFaceSpec(bot), [bot]);
  const estado = resolveBotState({ estado: estadoProp, bodyless, expression, mode });
  const photo = useMemo(() => photoSource(agent.photo ?? null, serverUrl(), appHeaders(lastCookie())), [agent.photo]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (photo?.uri) setFailed(false);
  }, [photo?.uri]);
  // The photo animated in the state it is in (doug-0167), where it moves at all: the still photo otherwise, and when
  // the GIF doesn't load. expo-image plays a GIF on both systems.
  const moodPath = photo && live ? agent.photoMoods?.[photoMoodOfState(estado)] : undefined;
  const mood = useMemo(
    () => (moodPath ? photoSource(moodPath, serverUrl(), appHeaders(lastCookie())) : null),
    [moodPath],
  );
  const [moodFailed, setMoodFailed] = useState<string | null>(null);
  const working = estado === "pensando" || estado === "trabalhando";
  const label = name
    ? tr(working ? "mobile.a11y.agentWorking" : "mobile.a11y.agent", { name })
    : tr("mobile.a11y.agentPlain");
  const inset = Math.round(size * PHOTO_INSET);
  const seedKey = agent.id ?? agent.handle ?? agent.name ?? name ?? spec.nome;

  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={{ width: size, height: size }}>
      {mood && moodFailed !== mood.uri && !failed ? (
        <MovingImage
          source={mood}
          onError={() => setMoodFailed(mood.uri)}
          contentFit="cover"
          accessibilityIgnoresInvertColors
          style={[
            styles.photo,
            {
              top: inset,
              left: inset,
              width: size - inset * 2,
              height: size - inset * 2,
              borderRadius: radius ?? size * PHOTO_RADIUS,
              opacity: bodyless ? 0.4 : 1,
            },
          ]}
        />
      ) : photo && !failed ? (
        <Image
          source={photo}
          onError={() => setFailed(true)}
          resizeMode="cover"
          accessibilityIgnoresInvertColors
          style={[
            styles.photo,
            {
              top: inset,
              left: inset,
              width: size - inset * 2,
              height: size - inset * 2,
              borderRadius: radius ?? size * PHOTO_RADIUS,
              opacity: bodyless ? 0.4 : 1,
            },
          ]}
        />
      ) : (
        <BotVivoMobile
          spec={spec}
          estado={estado}
          size={size}
          seedKey={seedKey}
          live={live}
          material={bot.materialDoKit}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({ photo: { position: "absolute" } });

/** An agent's face: its photo or its live avatar kit 0.3 bot (`AgentAvatarView`). */
export const AgentAvatar = memo(
  AgentAvatarView,
  (a, b) =>
    a.size === b.size &&
    a.mode === b.mode &&
    a.estado === b.estado &&
    a.live === b.live &&
    a.name === b.name &&
    a.expression === b.expression &&
    a.bodyless === b.bodyless &&
    a.radius === b.radius &&
    a.agent.color === b.agent.color &&
    a.agent.id === b.agent.id &&
    a.agent.name === b.agent.name &&
    a.agent.handle === b.agent.handle &&
    a.agent.role === b.agent.role &&
    a.agent.builtin === b.agent.builtin &&
    a.agent.photo === b.agent.photo &&
    a.agent.photoMoods === b.agent.photoMoods &&
    a.agent.shape === b.agent.shape &&
    a.agent.figure === b.agent.figure &&
    a.agent.material === b.agent.material &&
    a.agent.eyes === b.agent.eyes &&
    a.agent.accessory === b.agent.accessory,
);
