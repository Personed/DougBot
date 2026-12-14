import type { AgentEditors } from "@talos/client";
import { useRoles } from "@talos/client";
import { agentGrammar } from "@talos/client/lib/grammar";
import { isEveryone, sortRoles } from "@talos/client/lib/roles";
import { AccessDialog, type AccessSubject, Avatar, Icon, RoleMark } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";

type Level = "edit";

/**
 * "Quem pode editar" (ADR 0085 addendum of 2026-11-17) in the kit's shared access dialog: who looks after the agent
 * (its owner, the administrators and who edits agents and talks to it) always edits, as a fixed row, and the roles and
 * people added edit too. Its owner is never one of them: they always edit. `onSave` gets the people and roles picked
 * (none: only who looks after it).
 */
export function AgentEditorsDialog({
  agentName,
  ownerUserId,
  value,
  saving,
  onSave,
  onClose,
}: {
  agentName: string;
  ownerUserId: string | null;
  value: AgentEditors;
  saving?: boolean;
  onSave: (next: AgentEditors) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const roles = useRoles(org.id);
  const dir = useDirectory(org.id);
  const g = agentGrammar(agentName);
  const [picked, setPicked] = useState<Set<string>>(
    () =>
      new Set([
        ...value.roleIds.map((id) => `r:${id}`),
        ...value.userIds.filter((id) => id !== ownerUserId).map((id) => `u:${id}`),
      ]),
  );
  const level = { value: "edit" as const, label: t("editors.access.level") };
  const subjects: AccessSubject[] = [
    ...sortRoles((roles.data?.roles ?? []).filter((r) => !isEveryone(r))).map((r) => ({
      id: `r:${r.id}`,
      name: r.name,
      detail: t("editors.access.roleDetail"),
      group: t("editors.access.roles"),
      lead: <RoleMark color={r.color} icon={r.icon} size={24} />,
    })),
    ...dir.members
      .filter((m) => m.userId !== ownerUserId)
      .map((m) => ({
        id: `u:${m.userId}`,
        name: m.name,
        detail: m.email,
        group: t("editors.access.people"),
        lead: <Avatar kind="person" size="sm" name={m.name} imageUrl={m.image} />,
      })),
  ];
  return (
    <AccessDialog<Level>
      title={t("editors.title", g)}
      description={t("editors.access.text", g)}
      note={t("editors.note", g)}
      base={[
        {
          id: "keepers",
          name: t("editors.access.base", g),
          detail: t("editors.access.baseDetail", g),
          lead: <Icon name="audienceOwner" size={20} />,
          level: "edit",
          levels: [level],
          onChange: () => {},
        },
      ]}
      subjects={subjects}
      levelOf={(s) => (picked.has(s.id) ? "edit" : undefined)}
      levelsFor={() => [level]}
      onLevelChange={(s, next) =>
        setPicked((p) => {
          const out = new Set(p);
          if (next) out.add(s.id);
          else out.delete(s.id);
          return out;
        })
      }
      labels={{
        add: t("editors.access.add"),
        addList: t("editors.access.add"),
        addSearch: t("editors.access.addSearch"),
        noResults: t("editors.access.noMatch"),
        removeOf: (name) => t("common.removeName", { name }),
        levelOf: (name) => t("editors.access.levelOf", { name }),
        close: t("common.close"),
        cancel: t("common.cancel"),
        save: t("common.save"),
      }}
      saving={saving}
      onSave={() => {
        const ids = [...picked];
        const of = (prefix: string) => ids.filter((id) => id.startsWith(prefix)).map((id) => id.slice(2));
        onSave({ userIds: of("u:"), roleIds: of("r:") });
      }}
      onClose={onClose}
    />
  );
}
