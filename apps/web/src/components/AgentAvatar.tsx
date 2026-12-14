import type { Actor, RunBotState } from "@talos/client";
import { agentStateIn, botStateIn, createFinishTracker } from "@talos/client";
import { type AgentFace, agentFaceWord, isOutOfOffice } from "@talos/client/lib/presence";
import { splitAtNames } from "@talos/client/lib/text";
import {
  type AgentAppearance,
  type AgentState,
  Avatar,
  type AvatarProps,
  type PhotoMood,
  PixelSpinner,
  type PixelSpinnerSize,
} from "@talos/ui";
import { type ReactNode, useEffect, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { colorOf } from "@/components/Sky";
import { useDirectory } from "@/hooks/useDirectory";
import { useAgentPresence, usePersonPresence } from "@/hooks/usePresence";
import { opensItsBlock } from "@/lib/inline";
import { lookOf } from "@/lib/look";
import { useStreams } from "@/realtime/context";

type AgentAvatarProps = Omit<AvatarProps, "kind" | "running" | "state" | "appearance" | "presence"> & {
  /** A real agent: its look from the directory, its live state from the run store. */
  agentId?: string;
  /** An agent object at hand (an onboarding preset, the customizer's draft: its name, trade and a photo picked). */
  agent?: {
    id?: string;
    appearance?: unknown;
    name?: string;
    handle?: string;
    role?: string;
    photo?: string | null;
    photoMoods?: Partial<Record<PhotoMood, string>> | null;
  } | null;
  /** Overrides the look (the customizer's preview and choices). */
  appearance?: AgentAppearance;
  channelId?: string;
  state?: AgentState;
  /** Shows the "running" halo (a preview without a live run). */
  running?: boolean;
  /** Out of office (its plan or budget is spent): asleep while none of its runs works. */
  asleep?: boolean;
  /**
   * Its presence badge (ADR 0084): `true` reads it live (from its work, offline with no AI), a value draws that one.
   * Only where presence matters (the sidebar, member lists, profile cards, messages), never on the tiny receipts.
   */
  presence?: boolean | AgentFace | null;
};

/**
 * The only way `apps/web` draws an agent: the living symbol with the agent's
 * appearance (color, eyes, accessory) and, for a real agent, the live run
 * state (looks around while it thinks, dash eyes while words arrive).
 * `channelId` limits the state to one conversation; `state` overrides it.
 */
export function AgentAvatar(props: AgentAvatarProps) {
  const id = props.agentId ?? props.agent?.id;
  if (id) {
    if (props.state !== undefined && props.presence !== true) {
      return <StaticAgentAvatar {...props} agentId={id} />;
    }
    return <SubscribedAgentAvatar {...props} agentId={id} />;
  }
  const { agent, appearance, state, running, asleep: _s, channelId: _c, agentId: _a, presence: _p, ...rest } = props;
  const given = typeof props.presence === "string" ? props.presence : null;
  const draft = agent as
    | {
        name?: string;
        handle?: string;
        role?: string;
        builtin?: string | null;
        photo?: string | null;
        photoMoods?: Partial<Record<PhotoMood, string>> | null;
      }
    | null
    | undefined;
  return (
    <Avatar
      kind="agent"
      who={{ name: draft?.name ?? props.name, handle: draft?.handle, role: draft?.role, builtin: draft?.builtin }}
      imageUrl={draft?.photo ?? undefined}
      imageMoods={draft?.photoMoods ?? null}
      appearance={appearance ?? lookOf(agent)}
      state={state ?? (running ? "thinking" : undefined)}
      presence={given}
      {...rest}
    />
  );
}

/** An agent named in a line of text: its face at the text's size, then its name (`.ac-who`). */
export function AgentWho({
  agentId,
  name,
  appearance,
}: {
  agentId?: string;
  name: string;
  appearance?: AgentAppearance;
}) {
  return (
    <span className="ac-who" ref={markLead}>
      <AgentAvatar agentId={agentId} size="xs" name={name} appearance={appearance} />
      <b>{name}</b>
    </span>
  );
}

/**
 * Anyone named in a line of text: an agent's face or a person's, at the text's size, then their name (`.ac-who`).
 * `faceOnly` where the words after it say who, or say what it is (a calendar item's title after its owner's face).
 * `size` draws a face larger than the text (`--who-face` sets its box); an agent at `work` moves, or rests stopped.
 */
export function ActorWho({
  actor,
  name,
  faceOnly,
  size = "xs",
  work,
}: {
  actor: Actor;
  name: string;
  faceOnly?: boolean;
  size?: "xs" | "sm";
  work?: "running" | "stalled";
}) {
  return (
    <span className="ac-who" ref={markLead}>
      {actor.type === "agent" && work ? (
        <AgentAvatar
          agentId={actor.id}
          size={size}
          name={name}
          running={work === "running"}
          state={work === "running" ? "writing" : undefined}
          expression={work === "stalled" ? "closed" : undefined}
        />
      ) : (
        <ActorAvatar actor={actor} size={size} name={name} />
      )}
      {!faceOnly && <b>{name}</b>}
    </span>
  );
}

const markLead = (el: HTMLElement | null) => {
  el?.toggleAttribute("data-lead", opensItsBlock(el));
};

/** `text` with the agent's name, where it first stands as a word, drawn as `AgentWho`. */
export function withAgentFace(text: string, name: string, agentId?: string): ReactNode {
  return withAgentFaces(text, [{ name, agentId }]);
}

/** `text` with each agent's name, where it first stands as a word, drawn as `AgentWho` ("Atlas respondeu à Ada"). */
export function withAgentFaces(text: string, who: { name: string; agentId?: string }[]): ReactNode {
  const parts = splitAtNames(
    text,
    who.map((w) => w.name),
  );
  if (parts.every((p) => typeof p === "string")) return text;
  return (
    <>
      {parts.map((p, i) => {
        if (typeof p === "string") return p;
        const w = who[p];
        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
        return <AgentWho key={i} agentId={w?.agentId} name={w?.name ?? ""} />;
      })}
    </>
  );
}

function StaticAgentAvatar({
  agentId,
  agent,
  appearance,
  channelId: _c,
  state,
  running: _r,
  presence,
  asleep: _a,
  presenceLabel,
  ...rest
}: AgentAvatarProps & { agentId: string }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const known = dir.anyAgent(agentId);
  const resolvedPresence = typeof presence === "string" ? presence : null;
  return (
    <Avatar
      kind="agent"
      state={state}
      appearance={appearance ?? lookOf(known ?? agent)}
      who={
        known
          ? { name: known.name, handle: known.handle, role: known.role, builtin: known.builtin }
          : { name: rest.name }
      }
      imageUrl={(known as { photo?: string | null } | undefined)?.photo ?? undefined}
      initials={dir.agentInitials(agentId)}
      presence={resolvedPresence}
      presenceLabel={presenceLabel}
      {...rest}
    />
  );
}

function SubscribedAgentAvatar({
  agentId,
  agent,
  appearance,
  channelId,
  state,
  running,
  presence,
  asleep,
  presenceLabel,
  ...rest
}: AgentAvatarProps & { agentId: string }) {
  const { t } = useTranslation();
  // One combined stream subscription per dynamic avatar: both agent state and bot state derive from the same store update.
  const streamKey = useStreams(
    (s) => `${agentStateIn(s, agentId, channelId)}|${botStateIn(s, agentId, channelId) ?? ""}`,
  );
  const sep = streamKey.indexOf("|");
  const live = streamKey.slice(0, sep) as AgentState;
  const doingRaw = streamKey.slice(sep + 1);
  const doing = (doingRaw ? doingRaw : null) as RunBotState | null;
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const known = dir.anyAgent(agentId);
  // Read live presence once here instead of subscribing in both a wrapper and inner avatar. The bot shows its state on
  // every face (IDENTIDADE.md §7), the badge only where asked for (`presence`): a face at work with a dot beside it
  // reads as a fourth typing dot.
  const shown = useAgentPresence(agentId);
  const wantPresence = presence === true;
  const asks = shown?.waiting === true;
  const effectiveAsleep = asleep ?? isOutOfOffice(shown?.line);
  const idle = running ? "thinking" : asks ? "waiting" : effectiveAsleep ? "sleeping" : "idle";
  const finished = useJustFinished(agentId, doing);
  const resolvedPresence = wantPresence ? (shown?.presence ?? null) : typeof presence === "string" ? presence : null;
  return (
    <Avatar
      kind="agent"
      state={state ?? (live === "idle" ? idle : live)}
      estado={state ? undefined : (doing ?? (finished && !asks ? "terminou" : undefined))}
      appearance={appearance ?? lookOf(known ?? agent)}
      who={
        known
          ? { name: known.name, handle: known.handle, role: known.role, builtin: known.builtin }
          : { name: rest.name }
      }
      imageUrl={(known as { photo?: string | null } | undefined)?.photo ?? undefined}
      imageMoods={
        (known as { photoMoods?: Partial<Record<PhotoMood, string>> | null } | undefined)?.photoMoods ??
        (agent as { photoMoods?: Partial<Record<PhotoMood, string>> | null } | null | undefined)?.photoMoods ??
        null
      }
      initials={dir.agentInitials(agentId)}
      presence={resolvedPresence}
      presenceLabel={presenceLabel ?? (wantPresence && shown ? agentFaceWord(t, shown.presence) : undefined)}
      {...rest}
    />
  );
}

/**
 * A reply that just ended: the bot shows "terminou" (IDENTIDADE.md §7), then rests. Uses the shared finish tracker
 * (`packages/client/src/lib/bot-state.ts`, 4000 ms for the kit's 3.87 s celebration turn) so every face of the agent
 * celebrates together.
 */
const finishTracker = createFinishTracker();
function useJustFinished(agentId: string, live: RunBotState | null): boolean {
  const was = useRef<RunBotState | null>(live);
  useEffect(() => {
    finishTracker.onTransition(agentId, was.current, live);
    was.current = live;
  }, [agentId, live]);
  return useSyncExternalStore(
    finishTracker.subscribe,
    () => finishTracker.isFinished(agentId),
    () => false,
  );
}

/**
 * The working indicator for an agent's work (the pixel orbit in its own
 * tones); the neutral one is `Icon name="spinner"` / `PixelSpinner` alone.
 */
export function AgentSpinner({
  agentId,
  size = 14,
  label,
}: {
  agentId: string | null | undefined;
  size?: PixelSpinnerSize;
  label?: string;
}) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const agent = agentId ? dir.agentById.get(agentId) : undefined;
  return <PixelSpinner size={size} color={agent ? colorOf(agent) : undefined} label={label} />;
}

/**
 * Anyone's avatar by actor: agents get the living symbol with their look,
 * people their photo or initials.
 */
export function ActorAvatar({
  actor,
  name,
  ...rest
}: Omit<AvatarProps, "kind" | "running" | "state" | "imageUrl" | "appearance" | "presence"> & {
  actor: { type: "agent" | "person"; id: string };
  /** The live presence badge (ADR 0084). */
  presence?: boolean;
}) {
  if (actor.type === "agent") return <AgentAvatar agentId={actor.id} name={name} {...rest} />;
  return <PersonAvatar id={actor.id} name={name} {...rest} />;
}

type PersonAvatarProps = Omit<AvatarProps, "kind" | "imageUrl" | "presence"> & {
  id: string;
  /** The live presence badge (ADR 0084): as others see them (a hidden person reads offline), yours as you chose. */
  presence?: boolean;
};

/** A workspace member's face: the uploaded photo (or the sign-in one) or initials. */
export function PersonAvatar({ id, presence, ...rest }: PersonAvatarProps) {
  if (presence) return <PresentPersonAvatar id={id} {...rest} />;
  return <MemberAvatar id={id} presence={null} {...rest} />;
}

function PresentPersonAvatar({ id, ...rest }: Omit<PersonAvatarProps, "presence">) {
  const { t } = useTranslation();
  const shown = usePersonPresence(id);
  return (
    <MemberAvatar
      id={id}
      presence={shown?.presence ?? null}
      presenceLabel={shown ? t(`presence.${shown.presence}`) : undefined}
      {...rest}
    />
  );
}

function MemberAvatar({ id, name, ...rest }: Omit<AvatarProps, "kind" | "imageUrl"> & { id: string }) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  return <Avatar kind="person" name={name} imageUrl={dir.memberById.get(id)?.image} {...rest} />;
}
