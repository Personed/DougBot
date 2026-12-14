import { opensDetails } from "@talos/client/lib/audience";
import { type BotKitState, resolveBotState } from "@talos/client/lib/bot-state";
import { isOutOfOffice } from "@talos/client/lib/presence";
import { splitAtNames } from "@talos/client/lib/text";
import type { Expression } from "@talos/ui/agent/engine";
import { Fragment, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text as RNText, StyleSheet, View } from "react-native";
import { type Gaze, wearsDougLogo } from "@/agent/AgentAvatar";
import { useAgentLiveBotState } from "@/agent/bot-live-state";
import type { AgentLookInput } from "@/agent/looks";
import { type AgentMode, agentLayout, framedByDefault } from "@/agent/poses";
import { AgentAvatar, PersonAvatar, WithPresence } from "@/ui";
import { router } from "@/ui/navigation";
import { usePresenceOf } from "../status/hooks";
import { useDirectory } from "./hooks";
import { agentLook } from "./logic";
import { usePersonPhoto } from "./photo";
import { useSheetIfAny } from "./SheetHost";

/**
 * A person's or an agent's face. Agents are living bodies; long lists pass
 * `live={false}` (a still frame). `presence`: its badge on the corner (ADR 0084), ringed in `ring` (the surface
 * behind; default the page's color).
 */
export function Face({
  who,
  size,
  mode = "idle",
  estado,
  channelId,
  live = true,
  framed,
  presence = false,
  dot = true,
  ring,
  radius,
}: {
  who: { type: string; id: string | null } | null | undefined;
  size: number;
  mode?: AgentMode;
  estado?: BotKitState | undefined;
  channelId?: string | undefined;
  live?: boolean;
  /** Agents only: the sky tile (default by size, see AgentAvatar). */
  framed?: boolean;
  presence?: boolean;
  /** With `presence`: false omits the corner dot (e.g. a header whose subtitle already states the presence). */
  dot?: boolean;
  ring?: string;
  /** The tile's corner (default 30% of the side, see AgentAvatar). */
  radius?: number | undefined;
}) {
  const dir = useDirectory();
  const member = who?.type !== "agent" && who?.id ? dir.memberById.get(who.id) : undefined;
  const photo = usePersonPhoto(member ? (member.avatarUrl ?? member.image) : null);
  if (who?.type === "agent")
    return (
      <AgentFace
        agentId={who.id}
        size={size}
        mode={mode}
        estado={estado}
        channelId={channelId}
        live={live}
        framed={framed}
        presence={presence}
        dot={dot}
        ring={ring}
        radius={radius}
      />
    );
  const face = <PersonAvatar name={dir.nameOf(who) || "?"} size={size} photo={photo} radius={radius} />;
  if (!presence || !who?.id || !dot) return face;
  return (
    <Badged who={{ type: who.type, id: who.id }} size={size} ring={ring} inset={0}>
      {face}
    </Badged>
  );
}

/**
 * An agent's picture on a surface about it: a tap opens its profile and the sheet it sits on gives way. Plain for who
 * has no details to reach (`opensDetails`).
 */
export function OpensAgent({ agentId, children }: { agentId: string; children: ReactNode }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const sheet = useSheetIfAny();
  const agent = dir.anyAgent(agentId);
  if (!agent || !opensDetails(agent)) return <>{children}</>;
  return (
    <Pressable
      onPress={() => {
        sheet?.close();
        router.push(`/agent/${agentId}`);
      }}
      accessibilityRole="button"
      accessibilityLabel={t("profile.of", { name: agent.name })}
      hitSlop={8}
      style={({ pressed }) => pressed && whoStyles.pressed}
    >
      {children}
    </Pressable>
  );
}

/** An agent by id (its look from the directory); reads live run state (`botStateIn`) and celebration (`terminou`). */
export function AgentFace({
  agentId,
  size,
  mode = "idle",
  estado,
  channelId,
  live = true,
  framed,
  presence = false,
  dot = true,
  ring,
  gaze,
  expression,
  bodyless,
  radius,
}: {
  agentId: string | null | undefined;
  size: number;
  mode?: AgentMode;
  estado?: BotKitState | undefined;
  channelId?: string | undefined;
  live?: boolean;
  /** The sky tile (default by size, see AgentAvatar). */
  framed?: boolean;
  /** Its presence badge outside the corner (ADR 0084). */
  presence?: boolean;
  /** With `presence`: false omits the corner dot (e.g. a header whose subtitle already states the presence). */
  dot?: boolean;
  /** The surface behind the badge (default the page's color). */
  ring?: string;
  /** Where it looks for a moment (see `AgentAvatar`). */
  gaze?: Gaze | undefined;
  /** A face it holds for a moment (a hello, a cheer). */
  expression?: Expression | undefined;
  /** Only its sky in the frame: away on a routine. */
  bodyless?: boolean | undefined;
  /** The tile's corner (default 30% of the side, see AgentAvatar). */
  radius?: number | undefined;
}) {
  const dir = useDirectory();
  const look = agentLook(agentId ? dir.anyAgent(agentId) : undefined);
  const liveState = useAgentLiveBotState(agentId, channelId);
  const runState =
    liveState === "pensando" || liveState === "trabalhando" || liveState === "pedindo" ? liveState : null;
  const finished = liveState === "terminou";
  const moment = { gaze, expression, bodyless, radius };
  if (presence && agentId)
    return (
      <PresentAgentFace
        agentId={agentId}
        look={look}
        size={size}
        mode={mode}
        estado={estado}
        runState={runState}
        finished={finished}
        live={live}
        framed={framed}
        dot={dot}
        ring={ring}
        moment={moment}
      />
    );
  const resolved = resolveBotState({ estado, bodyless, expression, runState, finished, mode });
  return (
    <AgentAvatar
      agent={look}
      size={size}
      mode={mode}
      estado={resolved}
      live={live}
      framed={framed}
      {...(gaze ? { gaze } : {})}
      {...(expression ? { expression } : {})}
      {...(bodyless ? { bodyless } : {})}
      radius={radius}
    />
  );
}

function PresentAgentFace({
  agentId,
  look,
  size,
  mode,
  estado,
  runState,
  finished,
  live,
  framed,
  dot,
  ring,
  moment,
}: {
  agentId: string;
  look: AgentLookInput;
  size: number;
  mode: AgentMode;
  estado: BotKitState | undefined;
  runState: "pensando" | "trabalhando" | "pedindo" | null;
  finished: boolean;
  live: boolean;
  framed: boolean | undefined;
  dot: boolean;
  ring: string | undefined;
  moment: {
    gaze?: Gaze | undefined;
    expression?: Expression | undefined;
    bodyless?: boolean | undefined;
    radius?: number | undefined;
  };
}) {
  const shown = usePresenceOf().agent(agentId);
  const status = shown?.status?.status;
  const asleep = mode === "idle" && isOutOfOffice(status);
  const resolved = resolveBotState({
    estado,
    bodyless: moment.bodyless,
    expression: moment.expression,
    runState,
    finished,
    mode,
    presence: shown?.presence,
    asleep,
  });
  return (
    <Badged
      who={{ type: "agent", id: agentId }}
      size={size}
      ring={ring}
      inset={agentBadgeInset(look, size, framed)}
      corner={wearsDougLogo(look) ? "top" : "bottom"}
      dot={dot}
    >
      <AgentAvatar
        agent={look}
        size={size}
        mode={asleep ? "sleep" : mode}
        estado={resolved}
        live={live}
        framed={framed}
        {...(moment.gaze ? { gaze: moment.gaze } : {})}
        {...(moment.expression ? { expression: moment.expression } : {})}
        {...(moment.bodyless ? { bodyless: true } : {})}
        radius={moment.radius}
      />
    </Badged>
  );
}

/**
 * Where an agent's badge sits in from its box's right edge: in a tile, at the tile's corner; standing on its own
 * (the tiny faces, the big hero), at its body's (`agentLayout`), narrower than the box.
 */
export function agentBadgeInset(look: AgentLookInput, size: number, framed?: boolean): number {
  if (framed ?? framedByDefault(size)) return 0;
  const accessory = Boolean(look.accessory && look.accessory !== "none");
  return Math.round((size - agentLayout(size, accessory).inner) / 2);
}

/** A face with its presence (people's from the people, agents' from their work); none while it loads. */
function Badged({
  who,
  size,
  ring,
  inset,
  corner = "bottom",
  dot = true,
  children,
}: {
  who: { type: string; id: string };
  size: number;
  ring: string | undefined;
  inset: number;
  corner?: "bottom" | "top";
  dot?: boolean;
  children: ReactNode;
}) {
  const of = usePresenceOf();
  // An agent's face says free, at work, waiting on you, out or offline (ADR 0084 addendum); a person's, theirs.
  const presence = who.type === "agent" ? of.agent(who.id)?.presence : of.person(who.id)?.presence;
  return (
    <WithPresence
      size={size}
      presence={presence}
      inset={inset}
      corner={corner}
      dot={dot}
      {...(ring !== undefined ? { ring } : {})}
    >
      {children}
    </WithPresence>
  );
}

/**
 * An agent named in a line of text: its still face, the text's size, then its name (the web's `.ac-who`). A child of a
 * `<Text>`; the face is an inline view lifted onto the capitals. A space plus 0.2 of the size before it, 0.4 after, as
 * on the web; `lead` (it opens the text) drops the one before.
 */
export function AgentWho({
  agentId,
  name,
  size = 14,
  lead = false,
}: {
  agentId: string | null | undefined;
  name: string;
  size?: number;
  lead?: boolean;
}) {
  // A view inside a line of text sits on the baseline and iOS drops its margins, so the face touched the name: the
  // room around it is text (a narrow space before, unless it opens the line, and after), and it is lowered to sit on
  // the words' middle (its bottom on the baseline put it a little high next to lowercase text).
  return (
    <RNText style={whoStyles.who}>
      {lead ? "" : NARROW}
      <View style={{ width: size, height: size, transform: [{ translateY: Math.round(size * 0.2) }] }}>
        <AgentFace agentId={agentId} size={size} live={false} />
      </View>
      {NARROW}
      {name}
    </RNText>
  );
}

/** `text` with each agent's name, where it first stands as a word, drawn as `AgentWho`: children for a `<Text>`. */
export function withAgentFaces(
  text: string,
  who: { name: string; agentId: string | null | undefined }[],
  size?: number,
) {
  const parts = splitAtNames(
    text,
    who.map((w) => w.name),
  );
  if (parts.every((p) => typeof p === "string")) return text;
  return parts.map((p, i) =>
    typeof p === "string" ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
      <Fragment key={i}>{p}</Fragment>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: same
      <AgentWho key={i} agentId={who[p]?.agentId} name={who[p]?.name ?? ""} size={size} lead={i === 0} />
    ),
  );
}

/** A narrow no-break space: the gap between an inline face and its name, as text. */
const NARROW = "\u202F";

const whoStyles = StyleSheet.create({
  who: { fontWeight: "600" },
  pressed: { opacity: 0.6 },
});
