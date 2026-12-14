import { type Agent, type AgentEditors, useRoles, useUpdateAgent } from "@talos/client";
import { editorsOf, editorsSummary } from "@talos/client/lib/audience";
import { errorText } from "@talos/client/lib/errors";
import { agentGrammar } from "@talos/client/lib/grammar";
import { isEveryone, sortRoles } from "@talos/client/lib/roles";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { GroupedFooter, RoleMark, useToast } from "@/ui";
import { router } from "@/ui/navigation";
import { SettingsPage } from "../settings/parts";
import { AccessList, type AccessListRow } from "../shared/AccessList";
import { useDirectory, useOrgId } from "../shared/hooks";
import { goBack, successHaptic } from "../shared/parts";

type Level = "in" | "out";

/** Opens an agent's "Quem pode editar" (ADR 0085 addendum of 2026-11-17). */
export const openAgentEditors = (agentId: string) =>
  router.push({ pathname: "/agent-editors/[id]", params: { id: agentId } });

/** "Quem pode editar" in one line, the web's: its owner, then the people and roles it names, or "Só quem cuida dele". */
export function useEditorsSummary() {
  const { t } = useTranslation();
  const dir = useDirectory();
  const roles = useRoles(useOrgId()).data?.roles;
  return (agent: Agent) =>
    editorsSummary(
      t,
      agent,
      (id) => dir.memberById.get(id)?.name,
      (id) => roles?.find((r) => r.id === id)?.name,
    );
}

/**
 * "Quem pode editar" an agent (ADR 0085 addendum of 2026-11-17) on the shared `AccessList`, the phone's `AccessDialog`:
 * the roles and people who also change how it works (its instructions, role, skills and routines), Save in the bar.
 * Who looks after it (its owner, the administrators, who edits agents and talks to it) always edits. Opened from its
 * settings by its owner and who manages it (the server's rule, `setAgentEditors`).
 */
export function AgentEditorsScreen({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const dir = useDirectory();
  const agent = dir.agentById.get(agentId);
  if (!agent) return <SettingsPage title={t("editors.section")} />;
  return <EditorsForm key={agent.id} agent={agent} />;
}

function EditorsForm({ agent }: { agent: Agent }) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const dir = useDirectory();
  const roles = useRoles(orgId);
  const update = useUpdateAgent(orgId, agent.id);
  const g = agentGrammar(agent.name);
  const initial = editorsOf(agent);
  const [draft, setDraft] = useState<AgentEditors>(initial);
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id) => b.includes(id));
  const changed = !same(draft.userIds, initial.userIds) || !same(draft.roleIds, initial.roleIds);
  const busy = update.isPending;

  const save = () =>
    update.mutate(
      { editors: draft },
      {
        onSuccess: () => {
          successHaptic();
          toast({ title: t("editors.saved", g) });
          goBack();
        },
        onError: (err: unknown) => toast({ title: errorText(t, err, i18n.language), icon: "x" }),
      },
    );

  const levelName = (level: Level) => (level === "in" ? t("editors.access.level") : t("editors.access.out"));
  const pick = (list: "roleIds" | "userIds", id: string, label: string): AccessListRow<Level> => ({
    key: id,
    icon: list === "roleIds" ? "shield" : "person",
    label,
    level: draft[list].includes(id) ? "in" : "out",
    levels: ["out", "in"],
    onChange: (next) =>
      setDraft((d) => ({
        ...d,
        [list]: next === "in" ? [...d[list].filter((x) => x !== id), id] : d[list].filter((x) => x !== id),
      })),
  });
  const roleList = sortRoles((roles.data?.roles ?? []).filter((r) => !isEveryone(r)));
  // Its owner always edits it: never one of the names.
  const people = [...dir.memberById.values()].filter((m) => m.userId !== agent.ownerUserId);

  return (
    <SettingsPage
      title={t("editors.section")}
      locked={busy}
      action={{ label: t("common.save"), onPress: save, disabled: !changed || busy }}
    >
      <GroupedFooter>{t("editors.access.text", g)}</GroupedFooter>
      <View style={styles.bleed}>
        <AccessList
          levelName={() => t("editors.access.level")}
          rows={[
            {
              key: "keepers",
              icon: "members",
              label: t("editors.access.base", g),
              hint: t("editors.access.baseDetail", g),
              level: "in" as Level,
              levels: ["in"],
              onChange: () => {},
            },
          ]}
        />
        <AccessList
          title={t("editors.access.roles")}
          levelName={levelName}
          rows={roleList.map((r) => ({
            ...pick("roleIds", r.id, r.name),
            leading: <RoleMark color={r.color} icon={r.icon} size={24} />,
          }))}
        />
        <AccessList
          title={t("editors.access.people")}
          levelName={levelName}
          rows={people.map((m) => ({ ...pick("userIds", m.userId, m.name), ...(m.email ? { hint: m.email } : {}) }))}
        />
        <View style={styles.inset}>
          <GroupedFooter>{t("editors.note", g)}</GroupedFooter>
        </View>
      </View>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  // The shared access list brings its own side margins; the settings page has them already.
  bleed: { marginHorizontal: -16 },
  inset: { paddingHorizontal: 16 },
});
