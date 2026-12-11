import {
  useComputerSetup,
  useConnections,
  useInvitations,
  useJoinRequests,
  useMachines,
  useOverview,
  useSkills,
  useStorage,
  useWorkspaceUsesApi,
} from "@talos/client";
import { computerEdition } from "@talos/client/lib/computer";
import { can } from "@talos/client/lib/permissions";
import { settingsSectionNameKey } from "@talos/client/lib/personal-view";
import { Fragment, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { useOrg } from "@/providers/org";
import { GroupedFooter, GroupedHeader, GroupedList, GroupedRow, haptics } from "@/ui";
import { router } from "@/ui/navigation";
import { OrgAvatar } from "../shared/OrgAvatar";
import { devSectionShown, screenSectionLabelKey, screenSections } from "../shell/settings-sheet";
import { usePersonalView } from "./hooks";
import {
  areaValues,
  GROUP_LABEL,
  PERSONAL_ICON,
  personalSections,
  SETTINGS_GROUPS,
  type SettingsEntry,
  type SettingsGroup,
  type SettingsSection,
  simpleSections,
  visibleSections,
} from "./logic";
import { Gap, SettingsPage } from "./parts";

/** The rows whose group already says the rest get a shorter name (`mobile.settings.section.*`). */
const SHORT: Partial<Record<SettingsSection, string>> = {
  computers: "mobile.devices.title",
  members: "mobile.settings.section.members",
  invites: "settings.section.invites",
  roles: "mobile.settings.section.roles",
  access: "mobile.settings.section.access",
  connectors: "mobile.settings.section.connectors",
};

/**
 * The workspace's settings, a screen pushed from Você on the grouped gray, as the phone's own settings: the web's
 * entries as groups, each thing once. Workspace: the workspace itself (its mark, its name, what Geral holds) and GIFs.
 * Pessoas, IA e uso, Conectores, Avançado: one neutral tile and one short value per row (a count or a state), the
 * area's own screen says the rest. Owners get "Apagar <nome>" alone in red at the end, behind the
 * system's alert (one firm haptic as it confirms), then the proof and the hold. Opened often, so nothing animates
 * here beyond the rows' press highlight and the platform's push. A personal workspace gets its short list instead
 * (ADR 0159 §3, `PersonalSettingsList`), and a team's in simple mode its four entries (doug-0045, `SimpleSettingsList`).
 */
export function WorkspaceScreen() {
  const { personal, others } = usePersonalView();
  if (personal) return <PersonalSettingsList others={others} />;
  return <TeamSettingsList />;
}

/**
 * A team's settings (rule 4 of the redesign, docs/adr/doug-0057-redesign-vidro-celular.md): the settings sheet's five
 * sections in its words (Sua conta, Empresa, Pessoas e agentes, Governança for who may open it, Apps conectados, IA e
 * plano), then "Desenvolvedor" while Modo Dev is on (doug-0045's `advanced`), a screen of its own with every technical
 * section and deleting the workspace. Each row opens the same screen as anywhere else; nothing here changes what anyone may open.
 */
function TeamSettingsList() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { main } = simpleSections(org);
  const values = useAreaValues(main);
  const company = visibleSections(org).some((s) => s.id === "general");
  return (
    <SettingsPage title={t("settings.title")}>
      <Gap />
      <GroupedList>
        <GroupedRow
          key="account"
          icon="person"
          label={t("mobile.vidro.sheet.account")}
          chevron
          onPress={() => router.push("/me/account")}
        />
        {company ? (
          <GroupedRow
            key="general"
            icon="home"
            label={t("mobile.vidro.sheet.general")}
            chevron
            onPress={() => router.push("/settings/general")}
          />
        ) : null}
        {screenSections(main).map((s) => (
          <GroupedRow
            key={s.id}
            icon={s.icon}
            label={t(screenSectionLabelKey(s.id))}
            {...(values[s.id] ? { value: values[s.id] } : {})}
            chevron
            onPress={() => router.push(s.href as never)}
          />
        ))}
      </GroupedList>
      {devSectionShown(org) ? (
        <>
          <Gap />
          <GroupedList>
            <GroupedRow
              key="developer"
              icon="sliders"
              label={t("mobile.vidro.sheet.developer")}
              chevron
              onPress={() => router.push("/settings/advanced")}
            />
          </GroupedList>
        </>
      ) : null}
    </SettingsPage>
  );
}

/**
 * A personal workspace's settings (ADR 0159 §3): one list with no group names. Your account, then About you, AI and
 * apps, Plan and usage, Vault and Computers (and People once someone else is a member), each opening the same screen
 * as in a team's; then Advanced, a screen of its own with every other section, delegated approvals and deleting the
 * workspace. Nothing here changes what anyone may open.
 */
function PersonalSettingsList({ others }: { others: number | undefined }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { main } = personalSections(org, others);
  const values = useAreaValues(main);
  return (
    <SettingsPage title={t("settings.title")}>
      <Gap />
      <GroupedList>
        <GroupedRow
          key="account"
          icon="person"
          label={t("settings.section.account")}
          chevron
          onPress={() => router.push("/me/account")}
        />
        {main.map((s) => (
          <GroupedRow
            key={s.id}
            icon={PERSONAL_ICON[s.id] ?? s.icon}
            label={t(settingsSectionNameKey(org, s.id))}
            {...(values[s.id] ? { value: values[s.id] } : {})}
            chevron
            onPress={() => router.push(s.href as never)}
          />
        ))}
      </GroupedList>
      <Gap />
      <GroupedList>
        <GroupedRow
          key="advanced"
          icon="list"
          label={t("settings.advanced")}
          chevron
          onPress={() => router.push("/settings/advanced")}
        />
      </GroupedList>
    </SettingsPage>
  );
}

/**
 * Sections in the phone's groups, each with its header: the workspace itself by its mark and name, the rest by a
 * neutral tile, a short name and one value. `extra`: rows a group ends with (a
 * personal workspace's delegated approvals under People); a group with none of either draws nothing.
 */
export function SectionGroups({
  areas,
  extra,
  untitled,
}: {
  areas: readonly SettingsEntry[];
  extra?: Partial<Record<SettingsGroup, ReactElement>>;
  /** The group the screen's own title already names (Advanced on the Advanced screen): its rows, no header. */
  untitled?: SettingsGroup;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const values = useAreaValues(areas);
  const name = org?.name ?? "";
  return (
    <>
      {SETTINGS_GROUPS.map((group) => {
        const rows = areas.filter((s) => s.group === group);
        const more = extra?.[group];
        if (rows.length === 0 && !more) return null;
        return (
          <Fragment key={group}>
            {group === untitled ? <Gap /> : <GroupedHeader>{t(GROUP_LABEL[group])}</GroupedHeader>}
            <GroupedList>
              {rows.map((s) =>
                s.id === "general" ? (
                  <GroupedRow
                    key={s.id}
                    leading={<OrgAvatar logo={org?.logo} size={36} />}
                    label={name}
                    sub={t("mobile.settings.editSub")}
                    chevron
                    onPress={() => router.push(s.href as never)}
                  />
                ) : (
                  <GroupedRow
                    key={s.id}
                    icon={s.icon}
                    label={t(SHORT[s.id] ?? `settings.section.${s.id}`)}
                    {...(values[s.id] ? { value: values[s.id] } : {})}
                    chevron
                    onPress={() => router.push(s.href as never)}
                  />
                ),
              )}
              {more}
            </GroupedList>
          </Fragment>
        );
      })}
    </>
  );
}

/**
 * Owners: "Recomeçar o workspace", then "Delete <name>" in red, each behind the system's alert (one firm haptic as it
 * confirms), then the proof (and for a deletion the hold) on a screen of its own (ADR 0201, 0088). Nothing for anyone
 * else, nor while it is being deleted.
 */
export function DeleteWorkspaceRow() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const name = org?.name ?? "";
  if (org?.role !== "owner" || org.deletion) return null;
  const confirmDelete = () =>
    Alert.alert(t("deleteOrg.title", { name }), t("mobile.settings.deleteAlert"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("mobile.settings.deleteAction"),
        style: "destructive",
        onPress: () => {
          // One firm tap as the destructive step is taken, in the same moment the next screen comes.
          haptics.medium();
          router.push("/settings/delete");
        },
      },
    ]);
  const confirmReset = () =>
    Alert.alert(t("resetOrg.title", { name }), t("resetOrg.now"), [
      { text: t("common.cancel"), style: "cancel" },
      {
        text: t("resetOrg.submit"),
        style: "destructive",
        onPress: () => {
          haptics.medium();
          router.push("/settings/reset");
        },
      },
    ]);
  return (
    <>
      <Gap />
      <Gap />
      <GroupedList>
        <GroupedRow label={t("resetOrg.row.title")} danger onPress={confirmReset} />
      </GroupedList>
      <GroupedFooter>{t("resetOrg.row.text")}</GroupedFooter>
      <Gap />
      <GroupedList>
        <GroupedRow label={t("mobile.settings.deleteName", { name })} danger onPress={confirmDelete} />
      </GroupedList>
      <GroupedFooter>{t("mobile.settings.deleteFoot")}</GroupedFooter>
    </>
  );
}

/** Each area's value, as the web's tiles count (`areaValues`): asked only for the areas shown. */
export function useAreaValues(areas: readonly SettingsEntry[]) {
  const { t, i18n } = useTranslation();
  const { orgId, org } = useOrg();
  const shown = (id: string) => areas.some((s) => s.id === id);
  const overview = useOverview(orgId);
  const invitations = useInvitations(orgId, can(org, "invite_people"));
  const waiting = useJoinRequests(orgId, shown("invites"));
  const connections = useConnections(orgId);
  const skills = useSkills(orgId, shown("skills"));
  const machines = useMachines(orgId, shown("computers"));
  const storage = useStorage(orgId, shown("storage"));
  const edition = computerEdition(useComputerSetup(orgId, shown("storage")).data);
  const usesApi = useWorkspaceUsesApi(orgId);
  return areaValues(t, i18n.language, {
    overview: overview.data,
    usesApi,
    invitations: invitations.data?.length,
    waiting: waiting.data?.length,
    connectors: connections.data?.filter((x) => !x.revokedAt).map((x) => x.label),
    skills: skills.data?.length,
    computers: machines.data
      ? { count: machines.data.length, online: machines.data.filter((m) => m.online).length }
      : undefined,
    storage: storage.data && edition ? { kind: storage.data.kind, edition } : undefined,
  });
}
