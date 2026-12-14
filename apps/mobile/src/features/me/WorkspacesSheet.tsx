import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Text as RNText, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { CORES_BOTS } from "@/brand/tokens";
import { useOrg } from "@/providers/org";
import { Count, SheetScreen, Text, useTheme } from "@/ui";
import { GlassMenu, GlassMenuRow } from "@/ui/GlassMenu";
import { glassLook } from "@/ui/glass-look";
import { router } from "@/ui/navigation";
import { goBack } from "../shared/parts";
import { useOpenWorkspaceRow, useWorkspacesAcross, WorkspaceMark } from "./WorkspacesPages";
import { switcherRows } from "./workspaces-logic";

/**
 * "Seus workspaces" (the redesign's switcher, docs/adr/doug-0057-redesign-vidro-celular.md): every workspace of every
 * server and account this phone is signed in to (ADR 0154, ADR 0183) in one glass list, the open one first with its
 * check, the others with what waits there, each saying where it lives; then "Adicionar workspace ou entrar em outra
 * conta". From the workspace's name at the top of every place, and "Trocar" in the person's sheet. Tapping one closes
 * the sheet and switches with no sign-out: the screen under it shows the other workspace (`useOpenWorkspaceRow`).
 */
export function WorkspacesSheet() {
  const { t } = useTranslation();
  const { groups } = useWorkspacesAcross();
  const open = useOpenWorkspaceRow();
  const { orgId } = useOrg();
  const { height } = useWindowDimensions();
  const rows = switcherRows(groups, orgId);
  const cap = Math.round(height * 0.62);
  // The mock's lines: "talos.app · ana@" on the open one, "· outra conta" on another account's.
  const where = (r: (typeof rows)[number]) =>
    [r.place, r.whose ?? (r.otherAccount ? t("mobile.vidro.workspaces.otherAccount") : null)]
      .filter(Boolean)
      .join(" · ");
  return (
    // As tall as its rows (the mock's sheet hugs them); a long list scrolls inside, under a cap.
    <SheetScreen fit>
      <View style={styles.head}>
        <Text variant="display2" accessibilityRole="header" style={styles.grow}>
          {t("mobile.vidro.workspaces.title")}
        </Text>
        <Text variant="eyebrow">{String(rows.length)}</Text>
      </View>
      <List long={rows.length * ROW > cap} cap={cap}>
        <GlassMenu>
          {rows.map((r) => (
            <GlassMenuRow
              key={`${r.group.place}:${r.org.id}`}
              leading={<WorkspaceTile here={r.here} org={r.org} server={r.group.place} />}
              label={r.org.name}
              strong
              sub={where(r)}
              faint={r.group.quiet}
              trailing={
                r.here ? (
                  <HereMark />
                ) : r.org.unread > 0 ? (
                  // The mockups' `.n`: what waits there, on the lime.
                  <Count value={r.org.unread} size={11} inverted fill={CORES_BOTS.verde} color="#0A0A0A" />
                ) : null
              }
              onPress={() => open(r.group, r.org)}
            />
          ))}
        </GlassMenu>
      </List>
      <GlassMenu>
        <GlassMenuRow
          key="add"
          icon="plus"
          label={t("mobile.vidro.workspaces.add")}
          trailing={null}
          onPress={() => {
            goBack();
            router.push("/me/add-workspace");
          }}
        />
      </GlassMenu>
    </SheetScreen>
  );
}

/** A workspace row's height (38 mark, 12 above and below, the hairline). */
const ROW = 64;

/**
 * The rows: a plain column while they fit, a scroll view only past the cap. On iOS the form sheet takes the first scroll
 * view inside it as its own and lays it over the whole sheet: a short list in one was drawn over the title, off its
 * margins, with an empty band under it.
 */
function List({ long, cap, children }: { long: boolean; cap: number; children: ReactNode }) {
  if (!long) return <View>{children}</View>;
  return (
    <View style={{ height: cap }}>
      <ScrollView style={styles.grow} showsVerticalScrollIndicator={false} bounces={false}>
        {children}
      </ScrollView>
    </View>
  );
}

/** A workspace's 38-point mark: its logo, else its initial; the open one on the lime (the mockups' `.wsrow .wl`). */
function WorkspaceTile({
  here,
  org,
  server,
}: {
  here: boolean;
  org: Parameters<typeof WorkspaceMark>[0]["org"] & { name: string };
  server: string;
}) {
  const { scheme } = useTheme();
  if (org.logo) return <WorkspaceMark org={org} server={server} size={38} />;
  const look = glassLook(scheme, here && scheme === "dark" ? "green" : "plate");
  return (
    <View style={[styles.tile, look.rim, { borderWidth: look.rimWidth, backgroundColor: look.fill[1] }]}>
      <RNText style={[styles.initial, { color: look.ink }]}>{(org.name.trim()[0] ?? "?").toLocaleUpperCase()}</RNText>
    </View>
  );
}

/** The open workspace: a lime circle with its check (`.wsck`). */
function HereMark() {
  return (
    <View style={styles.here}>
      <RNText style={styles.hereText}>✓</RNText>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "center", paddingHorizontal: 6, paddingTop: 6, paddingBottom: 12 },
  grow: { flex: 1 },
  tile: {
    width: 38,
    height: 38,
    borderRadius: 11,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
  },
  initial: { fontFamily: "SpaceGrotesk_700Bold", fontSize: 15 },
  here: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: "#f9b32a",
    alignItems: "center",
    justifyContent: "center",
  },
  hereText: { color: "#0A0A0A", fontSize: 12, fontWeight: "800" },
});
