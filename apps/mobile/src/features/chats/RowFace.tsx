import { useRoster } from "@talos/client";
import { groupFaces } from "@talos/client/lib/group-faces";
import { isRightHand } from "@talos/client/lib/right-hand";
import { useMemo } from "react";
import { COMPACT_AVATAR } from "@/ui";
import { AgentFace, Face } from "../shared/Face";
import { GroupPhoto } from "../shared/GroupPhoto";
import { useDirectory, useOrgId } from "../shared/hooks";
import type { ConversationRow } from "./logic";

/**
 * A conversation's face on Conversas (the owner, 4 December 2026: no square behind it, as the web's list): an agent's
 * own body alone (moving while it works, asking while it waits on you) with its presence badge on its corner, ringed in
 * the page's color (rule 40); a person's photo with theirs; a group's photo or two of its faces, with none.
 */
export function RowFace({
  row,
  live,
  mode,
  asking,
  presence = true,
}: {
  row: ConversationRow;
  live: boolean;
  /** An agent's body: at rest, at work, or dozing (waiting for its computer). */
  mode: "idle" | "run" | "sleep";
  /** It waits on you: its face asks. */
  asking: boolean;
  /** Its presence badge; off while the unread count sits on the face's corner (`ListRow` `avatarBadge`). */
  presence?: boolean;
}) {
  if (row.kind === "dm" && row.with.type === "agent")
    return (
      <AgentFace
        agentId={row.with.id}
        channelId={row.channelId || undefined}
        size={COMPACT_AVATAR}
        framed={false}
        mode={mode}
        {...(asking ? { estado: "pedindo" as const } : {})}
        live={live}
        presence={presence}
      />
    );
  if (row.kind === "dm")
    return (
      <Face who={{ type: row.with.type, id: row.with.id }} size={COMPACT_AVATAR} live={false} presence={presence} />
    );
  if (row.kind === "channel") return <ChannelFace channelId={row.channelId} icon={row.icon} size={COMPACT_AVATAR} />;
  return null;
}

/**
 * A group's face on its row (the redesign's `.pair`): its photo, else two of its agents, read from the group's roster;
 * the "#" tile while that loads and for a group with fewer than two agents. Also the search's results.
 */
export function ChannelFace({
  channelId,
  icon,
  size,
}: {
  channelId: string | null;
  icon: string | null | undefined;
  size: number;
}) {
  const orgId = useOrgId();
  const dir = useDirectory();
  const roster = useRoster(orgId, channelId ?? "", Boolean(channelId) && !icon);
  // Two of its agents, else the "#": never one face alone nor a person's (`groupFaces`).
  const faces = useMemo(
    () =>
      groupFaces(roster.data ?? [], {
        photo: Boolean(icon),
        isDoug: (m) => isRightHand(dir.agentById.get(m.id)),
      }),
    [roster.data, icon, dir.agentById],
  );
  return <GroupPhoto icon={icon} size={size} faces={faces} />;
}
