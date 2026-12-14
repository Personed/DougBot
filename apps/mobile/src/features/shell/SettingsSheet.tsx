import { useOverview } from "@talos/client";
import { upperFirst } from "@talos/client/lib/format";
import { modeKey } from "@talos/client/lib/workspace-mode";
import { useTranslation } from "react-i18next";
import { Alert, Text as RNText, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DB_FONTES } from "@/brand/tokens";
import { signOut } from "@/features/account";
import { useOrg } from "@/providers/org";
import { Icon, type IconName, PersonAvatar, Segmented, THEME_PREFERENCES, type ThemePreference, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { GlassMenu, GlassMenuRow } from "@/ui/GlassMenu";
import { glassInk } from "@/ui/glass-look";
import { goBack, router } from "@/ui/navigation";
import { PressScale } from "@/ui/PressScale";
import { simpleSections, visibleSections } from "../settings/logic";
import { useAreaValues } from "../settings/WorkspaceScreen";
import { firstName, genderOf } from "../shared/logic";
import { useMyFace } from "../shared/tabHeader";
import { talkEntry } from "../shortcuts/native";
import { devSectionShown, sheetSections } from "./settings-sheet";
import { initialsOf } from "./TabScreen";

/** The mockup's tiles for the workspace's sections (`V.conta`): a link for the apps, a spark for the AI. */
/** The mockup's glyphs (`conta`): the grid for people and agents, the link for apps, the spark for the AI. */
const SHEET_ICONS: Record<string, IconName> = { members: "grid", connectors: "link", usage: "sparkle" };

/**
 * Settings from the person's face (rule 4 of the redesign, the mockup's `conta`): a sheet with who you are and
 * "Trocar" (the workspaces), Sua conta and Notificações, the workspace's sections (Empresa, Pessoas e agentes, Apps
 * conectados, IA e plano) and, while Modo Dev is on, Desenvolvedor with every technical setting (connectors, keys,
 * webhooks, computers, tools per agent, audit, skills, databases, vault), then Sair. Modo Dev is each person's own
 * choice in the workspace (`chatPrefs.advanced`, the "Mostrar opções avançadas" of docs/adr/doug-0045-simple-mode.md),
 * switched in Geral, off by default, so the web and the phone show the same. Every row opens the screen it always
 * opened: nothing here changes what anyone may open.
 */
export function SettingsSheet() {
  const { t, i18n } = useTranslation();
  const { scheme, preference, setPreference } = useTheme();
  const ink = glassInk(scheme);
  const safe = useSafeAreaInsets();
  const { org, orgId } = useOrg();
  const me = useMyFace();
  const overview = useOverview(orgId).data;
  const { main } = simpleSections(org);
  const values = useAreaValues(main);
  const sections = sheetSections(main);
  // Empresa: the workspace's own page, for who may open it (everyone else has Sua conta above).
  const company = visibleSections(org).some((s) => s.id === "general");
  // "Pessoas e agentes" counts both, as its name says.
  const teamCount = overview ? String(overview.people + overview.agents) : values.members;
  // The person's role in their own grammar ("Dona · Estúdio Farol" for Ana), as the words for agents are.
  const female = genderOf(firstName(me.name)) === "F";
  const role = org
    ? upperFirst(t(modeKey(org, `mobile.me.role.${org.role}`), female ? { context: "female" } : {}), i18n.language)
    : "";
  const sub = [role, org?.name].filter(Boolean).join(" · ");
  // Closes the sheet, then opens what was asked over the screen behind it.
  const open = (href: string) => {
    goBack();
    setTimeout(() => router.push(href as never), 0);
  };
  const confirmSignOut = () =>
    Alert.alert(t("mobile.me.signOutConfirm"), t("mobile.me.signOutConfirmText"), [
      { text: t("mobile.common.cancel"), style: "cancel" },
      {
        text: t("mobile.me.signOut"),
        style: "destructive",
        onPress: () => {
          goBack();
          void signOut();
        },
      },
    ]);

  return (
    <ScrollView
      contentContainerStyle={[styles.sheet, { paddingBottom: Math.max(safe.bottom, 16) + 14 }]}
      showsVerticalScrollIndicator={false}
    >
      <View style={styles.who}>
        {me.photo ? (
          <PersonAvatar name={me.name} size={50} radius={25} photo={me.photo} />
        ) : (
          // The mockup's `.orb.md`: the initials on a glass sphere, as the face at the top of every place.
          <GlassCard kind="clear" radius={25} style={styles.orb}>
            <RNText style={[styles.initials, { color: ink.ink }]}>{initialsOf(me.name)}</RNText>
          </GlassCard>
        )}
        <View style={styles.whoWords}>
          <RNText numberOfLines={1} style={[styles.name, { color: ink.ink }]}>
            {me.name}
          </RNText>
          {sub ? (
            <RNText numberOfLines={1} style={[styles.role, { color: ink.ink3 }]}>
              {sub}
            </RNText>
          ) : null}
        </View>
        <PressScale
          onPress={() => open("/workspaces-sheet")}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.vidro.sheet.switch")}
        >
          <GlassCard kind="clear" radius={999} style={styles.switch}>
            <RNText style={[styles.switchWords, { color: ink.ink }]}>{t("mobile.vidro.sheet.switch")}</RNText>
          </GlassCard>
        </PressScale>
      </View>
      <GlassMenu>
        {/* The mockup's bubble for Sua conta (the person's own place), as its `conta`. */}
        <GlassMenuRow key="account" icon="chat" label={t("mobile.vidro.sheet.account")} onPress={() => open("/me")} />
        <GlassMenuRow
          key="notifications"
          icon="bell"
          label={t("mobile.me.notifications")}
          onPress={() => open("/me/notifications")}
        />
        {talkEntry.available() ? (
          <GlassMenuRow
            key="shortcuts"
            icon="mic"
            label={t("mobile.shortcuts.title")}
            onPress={() => open("/me/shortcuts")}
          />
        ) : null}
      </GlassMenu>
      <GlassMenu>
        {company ? (
          <GlassMenuRow
            key="general"
            icon="home"
            label={t("mobile.vidro.sheet.general")}
            onPress={() => open("/settings/general")}
          />
        ) : null}
        {sections.map((s) => {
          const value = s.id === "members" ? teamCount : values[s.id];
          return (
            <GlassMenuRow
              key={s.id}
              icon={SHEET_ICONS[s.id] ?? s.icon}
              label={t(`mobile.vidro.sheet.${s.id}`)}
              {...(value ? { value } : {})}
              onPress={() => open(s.href)}
            />
          );
        })}
        {devSectionShown(org) ? (
          <GlassMenuRow
            key="developer"
            icon="sliders"
            label={t("mobile.vidro.sheet.developer")}
            onPress={() => open("/settings/advanced")}
          />
        ) : null}
      </GlassMenu>
      <GlassMenu>
        <View style={styles.appearance}>
          <View style={styles.appearanceHead}>
            <GlassCard kind="clear" radius={10} style={styles.tile}>
              <Icon name={scheme === "dark" ? "moon" : "sun"} size={16} color={ink.ink} />
            </GlassCard>
            <RNText style={[styles.appearanceLabel, { color: ink.ink }]}>{t("mobile.me.appearance")}</RNText>
          </View>
          <Segmented
            wide
            value={preference}
            onChange={(next) => setPreference(next as ThemePreference)}
            items={THEME_PREFERENCES.map((key) => ({ key, label: t(`places.settings.theme.${key}`) }))}
          />
        </View>
      </GlassMenu>
      <GlassMenu>
        <GlassMenuRow key="signOut" label={t("mobile.me.signOut")} danger onPress={confirmSignOut} />
      </GlassMenu>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // The mockup's `.sheet`: 18 at the sides, the face 29 under the top (the grabber's 10, 5 and 14), 14 apart.
  sheet: { paddingHorizontal: 18, paddingTop: 29, gap: 14 },
  who: { flexDirection: "row", alignItems: "center", gap: 12 },
  whoWords: { flex: 1, minWidth: 0 },
  name: { fontFamily: DB_FONTES.titulo800, fontSize: 18, lineHeight: 24, letterSpacing: -0.4 },
  role: { fontFamily: DB_FONTES.texto400, fontSize: 12.5, lineHeight: 17 },
  orb: { width: 50, height: 50, alignItems: "center", justifyContent: "center" },
  initials: { fontFamily: DB_FONTES.titulo700, fontSize: 15 },
  switch: { height: 34, paddingHorizontal: 14, alignItems: "center", justifyContent: "center" },
  switchWords: { fontFamily: DB_FONTES.texto600, fontSize: 13 },
  appearance: { paddingHorizontal: 16, paddingVertical: 14, gap: 12 },
  appearanceHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  tile: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
  appearanceLabel: { fontFamily: DB_FONTES.texto400, fontSize: 14.5, lineHeight: 21 },
});
