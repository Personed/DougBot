import { useIssues, useOverview, useRoutines } from "@talos/client";
import { labShape } from "@talos/client/lib/simple-mode";
import { memo, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text as RNText, StyleSheet, View } from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { useOrg } from "@/providers/org";
import { EmptyState, Icon, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk } from "@/ui/glass-look";
import { PressScale } from "@/ui/PressScale";
import { CARD_PAD, SCREEN_X } from "@/ui/rhythm";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { todayGlance } from "../calendar/agenda";
import { useAgenda } from "../calendar/hooks";
import { openTool, type ToolShown, useAllTools } from "../chats/AllSheet";
import { matches } from "../search/logic";
import { useOrgId } from "../shared/hooks";
import { TabScreen } from "./TabScreen";
import { toolLiveLine, toolTiles } from "./tools";

/**
 * Ferramentas (rule 15): every tool that isn't one of the five places, as glass tiles two to a row: Tarefas, Rotinas,
 * Arquivos, Agenda, WhatsApp, Painéis, Mídia and Time first, then everything that used to be in Início's "Mais" and
 * the old Ajustes tab (rule 2: nothing deleted, it moves). A count where something waits. Plain views, no blur.
 */
export function ToolsScreen() {
  const { t } = useTranslation();
  const { tools } = useAllTools({ whatsappCount: true });
  // What a tile knows now (the mockups' "4 fazendo agora", "6 automáticas"): the same reads the pages make.
  const orgId = useOrgId();
  const issues = useIssues(orgId).data;
  const routines = useRoutines(orgId).data;
  const overview = useOverview(orgId).data;
  const agenda = useAgenda();
  const todayCount = useMemo(
    () => (agenda.query.data ? todayGlance(agenda.scheduleItems, agenda.today, new Date()).count : null),
    [agenda.query.data, agenda.scheduleItems, agenda.today],
  );
  const facts = {
    today: todayCount,
    doing: issues ? issues.filter((i) => i.status === "in_progress").length : null,
    automatic: routines ? routines.filter((r) => r.state === "active" || r.state === "running").length : null,
    agents: overview?.agents ?? null,
    people: overview?.people ?? null,
  };
  // Procurar in place: the tiles whose name or line holds the words.
  const [query, setQuery] = useState("");
  // The lab's shape: Memória's notes in place of the wiki, and no Quadros or Propostas (`LAB_OUT`).
  const lab = labShape(useOrg().org);
  const shown: ToolShown[] = lab
    ? [...tools, { key: "memory", href: "/notes", icon: "brain", label: t("lab.memory"), count: 0 }]
    : tools;
  const tiles = toolTiles(shown, lab)
    .map((tool) => ({ tool, line: toolLiveLine(t, tool, facts) ?? t(`mobile.vidro.toolLine.${tool.key}`) }))
    .filter(({ tool, line }) => matches(query, tool.label, line));
  return (
    <TabScreen title={t("mobile.vidro.place.tools")} find={{ query, onQuery: setQuery }}>
      {tiles.length === 0 && query.trim() ? (
        <EmptyState size="inline" title={t("mobile.find.nothing", { q: query.trim() })} />
      ) : (
        <View style={styles.grid}>
          {tiles.map(({ tool, line }) => (
            <ToolTile key={tool.key} tool={tool} line={line} />
          ))}
        </View>
      )}
    </TabScreen>
  );
}

const ToolTile = memo(function ToolTile({ tool, line }: { tool: ToolShown; line: string }) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const open = useCallback(() => openTool(tool), [tool]);
  return (
    <PressScale
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={tool.count > 0 ? `${tool.label}, ${tool.count}` : tool.label}
      style={styles.cell}
    >
      <GlassCard radius={22} style={styles.tile}>
        <View style={styles.head}>
          <GlassCard kind="clear" radius={12} style={styles.glyph}>
            {/* The grid's glyphs are all one line, WhatsApp's too (its round bubble, the mockup's): no brand color. */}
            <Icon name={tool.icon === "whatsapp" ? "bubble" : tool.icon} size={18} color={ink.ink} />
          </GlassCard>
          {tool.count > 0 ? (
            <RNText maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[styles.count, { color: ink.ink }]}>
              {tool.count > 99 ? "99+" : String(tool.count)}
            </RNText>
          ) : null}
        </View>
        <View style={styles.words}>
          <RNText numberOfLines={1} style={[styles.name, { color: ink.ink }]}>
            {tool.label}
          </RNText>
          <RNText numberOfLines={1} style={[styles.line, { color: ink.ink3 }]}>
            {line}
          </RNText>
        </View>
      </GlassCard>
    </PressScale>
  );
});

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: SCREEN_X, gap: 12 },
  // Two to a row: half the row less the gap.
  cell: { width: "47.5%", flexGrow: 1 },
  tile: { minHeight: 122, padding: CARD_PAD },
  head: { flexDirection: "row", alignItems: "flex-start" },
  glyph: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  count: { marginLeft: "auto", fontFamily: DB_FONTES.titulo800, fontSize: 20, lineHeight: 24, letterSpacing: -0.6 },
  words: { marginTop: "auto", paddingTop: 14 },
  name: { fontFamily: DB_FONTES.texto600, fontSize: 15, lineHeight: 20 },
  line: { fontFamily: DB_FONTES.texto400, fontSize: 12, lineHeight: 16 },
});
