import { useAgentAccess, useCatalog, useConnections, useUpdateAgent } from "@talos/client";
import { asksAt, type Level, levelOf, nextLevel, resourcesOf } from "@talos/client/lib/access-levels";
import { APPROVALS_LEVELS, approvalsLevelOf } from "@talos/client/lib/approvals-level";
import { managesAgent, seesDetails } from "@talos/client/lib/audience";
import { can } from "@talos/client/lib/permissions";
import { isRightHand } from "@talos/client/lib/right-hand";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { useOrg } from "@/providers/org";
import { EmptyState, GroupedHeader, GroupedList, GroupedRow } from "@/ui";
import { router } from "@/ui/navigation";
import { Note } from "../ai/parts";
import { ConnectorIcon } from "../connectors/ConnectorIcon";
import { openRightHandSettings } from "../right-hand/SettingsScreen";
import { resourceName, useConnectedById, useSetLevels } from "../settings/hooks";
import { AREA_ICON } from "../settings/logic";
import { Gap, SettingsPage } from "../settings/parts";
import { useColors, useDirectory, useErrorToast, useMeId, useOrgId } from "../shared/hooks";
import { pickOne } from "../shared/PickerSheet";
import { tapHaptic } from "../shared/parts";
import { AlwaysApproved } from "./AgentSettingsScreen";
import { openAgentAccess } from "./InstructionsScreen";

/** Opens an agent's permissions screen from its profile. */
export const openAgentPermissions = (agentId: string) =>
  router.push({ pathname: "/agent-permissions/[id]", params: { id: agentId } });

/**
 * An agent's permissions ("Permissões"): connected apps with instant toggles (or read-only state), built-in areas,
 * approval level ("Pede seu ok"), and always-approved rules.
 */
export function AgentPermissionsScreen({ agentId }: { agentId: string }) {
  const { t } = useTranslation();
  const c = useColors();
  const orgId = useOrgId();
  const { org } = useOrg();
  const meId = useMeId();
  const failed = useErrorToast();
  const agent = useDirectory().agentById.get(agentId);
  const details = seesDetails(agent);
  const access = useAgentAccess(orgId, agentId, details);
  const connections = useConnections(orgId, details).data;
  const catalog = useCatalog();
  const connected = useConnectedById();
  const levels = useSetLevels();
  const update = useUpdateAgent(orgId, agentId);

  if (!agent || !details) {
    return (
      <SettingsPage title={t("mobile.vidro.places.permissions")}>
        <EmptyState icon="agent" title={t("mobile.agentEdit.missing")} />
      </SettingsPage>
    );
  }

  const manages = managesAgent(agent);
  const rightHand = isRightHand(agent);
  const mine = Boolean(meId && agent.ownerUserId === meId);
  const pending = levels.isPending ? levels.variables : undefined;
  const resources = access.data ? resourcesOf(access.data) : [];
  const connectors = resources.filter((r) => r.kind === "connector");
  const builtins = resources.filter((r) => r.kind === "builtin");
  const unavailable = access.isError && (access.error as { status?: number } | null)?.status === 404;

  const approvalsLevel = (update.isPending ? update.variables?.approvalsLevel : undefined) ?? approvalsLevelOf(agent);

  const chooseApprovalsLevel = async () => {
    const picked = await pickOne({
      title: t("approvalsLevel.title"),
      note: t("approvalsLevel.lead", { name: agent.name }),
      value: approvalsLevel,
      options: APPROVALS_LEVELS.map((value) => ({
        key: value,
        label: t(`approvalsLevel.${value}.title`),
        sub: t(`approvalsLevel.${value}.text`),
        subLines: 3,
      })),
    });
    const next = APPROVALS_LEVELS.find((value) => value === picked);
    if (next && next !== approvalsLevel) {
      update.mutate({ approvalsLevel: next }, { onError: failed });
    }
  };

  return (
    <SettingsPage title={t("mobile.vidro.places.permissions")} subtitle={agent.name}>
      {access.isLoading ? <ActivityIndicator color={c.muted} style={styles.loading} /> : null}
      {access.isError && !access.data ? (
        <View style={styles.note}>
          <Note icon={unavailable ? "info" : "x"}>{t(unavailable ? "access.unavailable" : "common.loadFailed")}</Note>
        </View>
      ) : null}

      <GroupedHeader>{t("mobile.vidro.places.canUse")}</GroupedHeader>
      <GroupedList>
        {access.data && connectors.length === 0 ? (
          <GroupedRow label={t("agentPage.overview.noConnectors")} faint />
        ) : (
          connectors.map((r) => {
            const asked = pending?.agentId === agentId ? pending.changes[r.id] : undefined;
            const level = asked ?? levelOf(r);
            const def = catalog.data?.connectors.find((d) => d.id === r.connector) ?? null;
            const image = r.connectionId ? connected.get(r.connectionId)?.image : null;
            const on = level !== "none";
            const account = connections?.find((x) => x.id === r.connectionId)?.accountLabel?.trim() || null;
            const sub = [level === "read" ? t("mobile.vidro.places.readOnly") : null, account]
              .filter(Boolean)
              .join(" · ");
            return (
              <GroupedRow
                key={r.id}
                leading={<ConnectorIcon def={def} image={image} label={r.label} size={30} />}
                label={r.label}
                {...(sub ? { sub } : {})}
                {...(manages
                  ? {
                      toggle: on,
                      disabled: levels.isPending,
                      onPress: () =>
                        levels.mutate(
                          { agentId, changes: { [r.id]: (on ? "none" : "write") satisfies Level } },
                          { onError: failed },
                        ),
                    }
                  : { value: on ? t("mobile.vidro.places.on") : t("mobile.vidro.places.off") })}
              />
            );
          })
        )}
        {can(org, "manage_connectors") ? (
          <GroupedRow
            icon="plug"
            label={t("simpleMode.agent.connect")}
            chevron
            onPress={() => router.push("/connectors")}
          />
        ) : null}
        {manages ? (
          <GroupedRow
            icon="sliders"
            label={t("settings.section.access")}
            chevron
            onPress={() => openAgentAccess(agentId)}
          />
        ) : null}
      </GroupedList>

      {builtins.length > 0 ? (
        <>
          <GroupedHeader>{t("access.kind.builtin")}</GroupedHeader>
          <GroupedList>
            {builtins.map((r) => {
              const asked = pending?.agentId === agentId ? pending.changes[r.id] : undefined;
              const level = asked ?? levelOf(r);
              const asks = asksAt(r, level).length > 0;
              return (
                <GroupedRow
                  key={r.id}
                  icon={AREA_ICON[r.area ?? ""] ?? "circle"}
                  label={resourceName(t, r, connected)}
                  {...(asks ? { sub: t("access.asksLegend") } : {})}
                  value={t(`access.level.${level}`)}
                  {...(manages
                    ? {
                        disabled: levels.isPending,
                        onPress: () => {
                          tapHaptic();
                          levels.mutate({ agentId, changes: { [r.id]: nextLevel(r, level) } }, { onError: failed });
                        },
                      }
                    : {})}
                />
              );
            })}
          </GroupedList>
        </>
      ) : null}

      <GroupedHeader>{t("mobile.vidro.places.asksOk")}</GroupedHeader>
      <GroupedList>
        <GroupedRow
          icon="shield"
          label={t("approvalsLevel.title")}
          value={t(`approvalsLevel.${approvalsLevel}.title`)}
          {...(rightHand
            ? { chevron: true, onPress: () => openRightHandSettings() }
            : manages
              ? {
                  menu: true,
                  disabled: update.isPending,
                  onPress: () => void chooseApprovalsLevel(),
                }
              : {})}
        />
      </GroupedList>
      <Gap />
      <AlwaysApproved agentId={agentId} name={agent.name} mayRemove={mine || can(org, "approve_actions")} />
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  loading: { marginVertical: 16 },
  note: { paddingHorizontal: 4, paddingTop: 10 },
});
