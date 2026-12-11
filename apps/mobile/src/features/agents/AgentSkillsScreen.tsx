import { type AgentSkill, keys, useAgentSkills, useSkillAction } from "@talos/client";
import { editsAgent, managesAgent, seesDetails } from "@talos/client/lib/audience";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { EmptyState, GroupedFooter, GroupedList, GroupedRow, SearchField } from "@/ui";
import { router } from "@/ui/navigation";
import { Note } from "../ai/parts";
import { searchSkills } from "../settings/logic";
import { Gap, SettingsPage } from "../settings/parts";
import { useColors, useDirectory, useErrorToast, useOrgId } from "../shared/hooks";

/** Opens an agent's skills screen from its profile. */
export const openAgentSkills = (agentId: string) =>
  router.push({ pathname: "/agent-skills/[id]", params: { id: agentId } });

/**
 * An agent's skills ("Habilidades"): toggles for who edits or manages the agent (sending the full library assignment
 * list on every change), or the enabled skills for read-only viewers.
 */
export function AgentSkillsScreen({ agentId }: { agentId: string }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const qc = useQueryClient();
  const failed = useErrorToast();
  const agent = useDirectory().agentById.get(agentId);
  const details = seesDetails(agent);
  const skills = useAgentSkills(orgId, agentId, details);
  const action = useSkillAction(orgId);
  const [q, setQ] = useState("");
  const [pending, setPending] = useState<Record<string, boolean>>({});

  if (!agent || !details) {
    return (
      <SettingsPage title={t("skills.agentTitle")}>
        <EmptyState icon="agent" title={t("mobile.agentEdit.missing")} />
      </SettingsPage>
    );
  }

  const editable = editsAgent(agent) || managesAgent(agent);
  const unavailable = skills.isError && (skills.error as { status?: number } | null)?.status === 404;
  const list = skills.data ?? [];
  const isEnabled = (s: AgentSkill) => pending[s.id] ?? s.enabled;
  const visible = editable ? list : list.filter((s) => s.enabled);
  const shown = searchSkills(visible, q);
  const sorted = editable
    ? [...shown].sort(
        (a, b) => Number(isEnabled(b)) - Number(isEnabled(a)) || a.name.localeCompare(b.name, i18n.language),
      )
    : shown;

  const toggleSkill = (target: AgentSkill) => {
    const all = skills.data ?? [];
    if (all.length === 0) return;
    const next = !isEnabled(target);
    setPending((p) => ({ ...p, [target.id]: next }));
    action.mutate(
      {
        type: "assign",
        agentId,
        skills: all.map((s) => ({
          skillId: s.id,
          enabled: s.id === target.id ? next : isEnabled(s),
        })),
      },
      {
        onSuccess: (saved) => {
          if (Array.isArray(saved)) qc.setQueryData(keys.agentSkills(orgId, agentId), saved);
        },
        onError: failed,
        onSettled: () =>
          setPending((p) => {
            const copy = { ...p };
            delete copy[target.id];
            return copy;
          }),
      },
    );
  };

  return (
    <SettingsPage title={t("skills.agentTitle")} subtitle={agent.name}>
      {unavailable ? (
        <View style={styles.note}>
          <Note icon="info">{t("skills.unavailable")}</Note>
        </View>
      ) : (
        <>
          <GroupedFooter>{t("skills.agentSubtitle", { name: agent.name })}</GroupedFooter>
          {skills.isLoading ? (
            <ActivityIndicator color={c.muted} style={styles.loading} />
          ) : skills.isError && !skills.data ? (
            <View style={styles.note}>
              <Note icon="x">{t("common.loadFailed")}</Note>
            </View>
          ) : (
            <>
              {list.length > 8 ? (
                <View style={styles.search}>
                  <SearchField
                    value={q}
                    onChangeText={setQ}
                    placeholder={t("skills.search")}
                    accessibilityLabel={t("skills.search")}
                  />
                </View>
              ) : (
                <Gap />
              )}
              {visible.length === 0 ? (
                <EmptyState icon="puzzle" size="panel" title={t("skills.agentEmpty", { name: agent.name })} />
              ) : sorted.length === 0 ? (
                <EmptyState icon="puzzle" size="inline" title={t("skills.noResults", { q: q.trim() })} />
              ) : (
                <GroupedList>
                  {sorted.map((s) =>
                    editable ? (
                      <GroupedRow
                        key={s.id}
                        icon="puzzle"
                        label={s.name}
                        sub={s.description}
                        subLines={2}
                        toggle={isEnabled(s)}
                        onPress={() => toggleSkill(s)}
                      />
                    ) : (
                      <GroupedRow
                        key={s.id}
                        icon="puzzle"
                        label={s.name}
                        sub={s.description}
                        subLines={2}
                        chevron
                        onPress={() => router.push(`/settings/skills/${s.id}`)}
                      />
                    ),
                  )}
                </GroupedList>
              )}
              {editable ? (
                <>
                  <Gap />
                  <GroupedList>
                    <GroupedRow
                      icon="sliders"
                      label={t("skills.manage")}
                      chevron
                      onPress={() => router.push("/settings/skills")}
                    />
                  </GroupedList>
                </>
              ) : null}
            </>
          )}
        </>
      )}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  loading: { marginVertical: 16 },
  note: { paddingHorizontal: 4, paddingTop: 10 },
  search: { paddingHorizontal: 4, paddingTop: 10, paddingBottom: 8 },
});
