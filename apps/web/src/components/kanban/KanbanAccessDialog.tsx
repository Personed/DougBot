import { type KanbanAudienceMode, type KanbanBoard, useRoles, useUpdateKanbanBoard } from "@talos/client";
import { isEveryone, sortRoles } from "@talos/client/lib/roles";
import { AccessDialog, type AccessLevel, type AccessSubject, Avatar, Icon, RoleMark } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useKanbanFailed } from "./parts";

type BoardLevel = "edit";

/** Board audience privacy editor (`everyone` | `people` [users + roles] | `owner`) using `@talos/ui` `AccessDialog`. */
export function KanbanAccessDialog({
  open,
  board,
  onClose,
}: {
  open: boolean;
  board: KanbanBoard;
  onClose: () => void;
}) {
  if (!open) return null;
  return <AccessInner key={board.id} board={board} onClose={onClose} />;
}

function AccessInner({ board, onClose }: { board: KanbanBoard; onClose: () => void }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const failed = useKanbanFailed();
  const roles = useRoles(org.id);
  const dir = useDirectory(org.id);
  const update = useUpdateKanbanBoard(org.id, board.id);
  const initialAudience = board.audience ?? { mode: "everyone" as const, userIds: [], roleIds: [] };
  const [mode, setMode] = useState<KanbanAudienceMode>(initialAudience.mode);
  const [picked, setPicked] = useState<Set<string>>(
    () =>
      new Set([...initialAudience.roleIds.map((id) => `r:${id}`), ...initialAudience.userIds.map((id) => `u:${id}`)]),
  );

  const creatorId = board.createdBy.type === "person" ? board.createdBy.id : null;
  const modeLevels: AccessLevel<KanbanAudienceMode>[] = [
    { value: "everyone", label: t("kanban.access.everyone") },
    { value: "people", label: t("kanban.access.people") },
    { value: "owner", label: t("kanban.access.owner") },
  ];
  const editLevel: AccessLevel<BoardLevel> = { value: "edit", label: t("editors.access.level") };

  const subjects: AccessSubject[] =
    mode === "owner"
      ? []
      : [
          ...sortRoles((roles.data?.roles ?? []).filter((r) => !isEveryone(r))).map((r) => ({
            id: `r:${r.id}`,
            name: r.name,
            detail: t("editors.access.roleDetail"),
            group: t("editors.access.roles"),
            lead: <RoleMark color={r.color} icon={r.icon} size={24} />,
          })),
          ...dir.members
            .filter((m) => m.userId !== creatorId)
            .map((m) => ({
              id: `u:${m.userId}`,
              name: m.name,
              detail: m.email,
              group: t("editors.access.people"),
              lead: <Avatar kind="person" size="sm" name={m.name} imageUrl={m.image} />,
            })),
        ];

  return (
    <AccessDialog<KanbanAudienceMode | BoardLevel>
      title={t("kanban.access.title")}
      description={t("kanban.access.subtitle")}
      base={[
        {
          id: "board-audience",
          name:
            mode === "everyone"
              ? t("kanban.access.everyone")
              : mode === "owner"
                ? t("kanban.access.owner")
                : t("kanban.access.people"),
          detail:
            mode === "everyone"
              ? t("kanban.access.everyoneAbout")
              : mode === "owner"
                ? t("kanban.access.ownerAbout")
                : t("kanban.access.peopleAbout"),
          lead: (
            <Icon
              name={mode === "everyone" ? "audienceEveryone" : mode === "owner" ? "audienceOwner" : "audiencePeople"}
              size={20}
            />
          ),
          level: mode,
          levels: modeLevels,
          onChange: (next) => setMode(next as KanbanAudienceMode),
        },
      ]}
      subjects={subjects}
      levelOf={(s) => (mode === "people" && picked.has(s.id) ? "edit" : undefined)}
      levelsFor={() => [editLevel]}
      onLevelChange={(s, next) => {
        if (next && mode !== "people") setMode("people");
        setPicked((prev) => {
          const out = new Set(prev);
          if (next) out.add(s.id);
          else out.delete(s.id);
          return out;
        });
      }}
      labels={{
        add: t("editors.access.add"),
        addList: t("editors.access.add"),
        addSearch: t("editors.access.addSearch"),
        noResults: t("editors.access.noMatch"),
        removeOf: (name) => t("common.removeName", { name }),
        levelOf: (name) => t("editors.access.levelOf", { name }),
        close: t("common.close"),
        cancel: t("common.cancel"),
        save: t("kanban.access.save"),
      }}
      saving={update.isPending}
      onSave={() => {
        const ids = [...picked];
        const of = (prefix: string) => ids.filter((id) => id.startsWith(prefix)).map((id) => id.slice(2));
        update.mutate(
          {
            audience: {
              mode,
              userIds: mode === "everyone" ? [] : of("u:"),
              roleIds: mode === "everyone" ? [] : of("r:"),
            },
          },
          { onError: failed, onSuccess: onClose },
        );
      }}
      onClose={onClose}
    />
  );
}
