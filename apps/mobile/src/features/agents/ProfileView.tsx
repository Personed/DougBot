import type { BotKitState } from "@talos/client/lib/bot-state";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Pressable, Text as RNText, ScrollView, type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, RadialGradient, Rect, Stop } from "react-native-svg";
import type { AgentLookInput } from "@/agent/looks";
import { DB_FONTES } from "@/brand/tokens";
import { AgentAvatar, type AgentMode, Button, Icon, type IconName, useTheme } from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { GlassMenu, GlassMenuRow } from "@/ui/GlassMenu";
import { glassInk } from "@/ui/glass-look";
import { PressScale } from "@/ui/PressScale";
import { SCREEN_X } from "@/ui/rhythm";
import { Stage } from "@/ui/Stage";
import { CHROME_MAX_SCALE } from "@/ui/type-scale";
import { botColor } from "../shared/bot-color";
import { useColors } from "../shared/hooks";

/*
 * An agent's profile on the phone, kept light: its face in its own glow, name, what it does and what it is on now,
 * Ligar / Tarefas / Ajustes, one box with what it can use, its month and who it answers to (read only), and its day.
 * Everything else about an agent is set up on the website or asked of the right hand. Drawn from plain values (the
 * screen reads them; the board shows samples).
 */

export interface ProfileFace {
  look: AgentLookInput;
  mode: AgentMode;
  estado?: BotKitState | undefined;
  expression?: "happy";
}

export interface ProfileToday {
  key: string;
  icon: IconName;
  title: string;
  sub: string;
  /** The words under the title in amber: it waits on you. */
  waiting?: boolean;
  onPress?: () => void;
}

/**
 * The four blocks of simple mode (docs/adr/doug-0045-simple-mode.md): what it does, what it may use, its AI said
 * exactly, what it spent. Each action only for who may take it.
 */
export interface ProfileSimple {
  /** Its instructions as written; `onEdit` for who may change them. */
  does: { text: string; empty: string; onEdit?: () => void };
  /** The apps it may use, by name; `onConnect` for who gives it more. Null: not shown to this viewer. */
  uses: { apps: string[]; empty: string; onConnect?: () => void } | null;
  /** "IA Claude · Modelo Opus 5.5 · Esforço alto", the maker's mark, and `onChange` for who picks its AI. */
  ai: { line: string; mark: string | null; onChange?: () => void };
  /** The month's share and its words; null: nothing to show this viewer. */
  spend: { percent: number | null; text: string; onPress?: () => void } | null;
}

export interface ProfileViewProps {
  face: ProfileFace;
  name: string;
  what: string | null;
  /** "Trabalhando · Capa do Ipê"; its dot lights green at work, amber when it waits on you. */
  state: { text: string; tone: "working" | "waiting" | "idle" } | null;
  actions: { key: string; icon: IconName; label: string; onPress: () => void; disabled?: boolean }[];
  /** The apps it can use, by name (the first few, then "+N"). Null: not shown to this viewer. */
  uses: string[] | null;
  /** This month's share used, 0–100, and its words ("42%"); null: nothing to show. */
  month: { percent: number; text: string; onPress?: () => void } | null;
  /** The agent it answers to; `none`: words for nobody. Null: not shown. */
  reportsTo: { look: AgentLookInput; name: string } | { none: string } | null;
  today: ProfileToday[];
  /** Words under "Hoje" when it did nothing today. */
  todayEmpty: string;
  /** The way to talk to it, at the foot. */
  talk: { label: string; onPress: () => void; disabled?: boolean } | null;
  /** A line under the box (why it can't be talked to, a notice). */
  note?: ReactNode;
  /** Room above the face for the bar (the native header in the app, a stand-in on the board). */
  top?: number;
  /** Shown over the screen's top (the board's stand-in bar). */
  header?: ReactNode;
  /**
   * Simple mode: these four blocks under the name, and "Avançado" opening the rest of the page in place (the actions,
   * who it answers to, the note and its day). Absent: the whole page, as with "Mostrar opções avançadas" on.
   */
  simple?: ProfileSimple;
  /** The right hand: its face is TALOS's logo (rule 6 of the redesign). */
  doug?: boolean;
  /**
   * "Pode usar" as the redesign's glass menu: each app it may use with its logo and, for who may change it, a switch.
   * Null: not shown to this viewer (the read-only names in `uses` stand in).
   */
  apps?: ProfileApp[] | null;
  /** "Pode usar" with no app yet: who may connect one gets this way to it. */
  onConnectApps?: () => void;
  /** "Como trabalha": its approvals, its AI, what it knows, each opening its own screen. */
  how?: ProfileHow[];
  /** Grouped glass menus for the organized profile layout. */
  menu?: ProfileMenuSection[];
}

export interface ProfileMenuRow {
  key: string;
  icon: IconName;
  label: string;
  sub?: string;
  value?: string;
  danger?: boolean;
  disabled?: boolean;
  onPress?: () => void;
}

export interface ProfileMenuSection {
  key: string;
  label?: string;
  rows: ProfileMenuRow[];
}

export interface ProfileApp {
  key: string;
  label: string;
  /** A second line (how far it may go, when not everything). */
  sub?: string;
  logo: ReactNode;
  on: boolean;
  /** Absent: shown, not changed here. */
  onToggle?: () => void;
  busy?: boolean;
}

export interface ProfileHow {
  key: string;
  label: string;
  value?: string;
  sub?: string;
  onPress?: () => void;
}

/** Tags shown before "+N". */
const TAGS_SHOWN = 3;
const FACE = 84;

/**
 * The redesign's profile (docs/adr/doug-0057-redesign-vidro-celular.md, mockup `agente`): on the stage, the big face (84, the
 * right hand's TALOS logo), its name and one line of what it does, Conversar in green and Ligar in clear glass, then
 * "Pode usar" (its apps with their logos and switches) and "Como trabalha" (asks for your ok, its AI, what it knows),
 * as glass menus. Everything else (Tarefas, Ajustes, its month, who it answers to, its day) stays under it, behind
 * "Avançado" in simple mode.
 */
export function ProfileView(p: ProfileViewProps) {
  const { t } = useTranslation();
  const c = useColors();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const insets = useSafeAreaInsets();
  const glow = botColor(p.face.look);
  const dot = p.state?.tone === "working" ? c.green : p.state?.tone === "waiting" ? c.amber : c.faint;
  const call = p.actions.find((a) => a.key === "call");
  return (
    <View style={styles.screen}>
      <Stage />
      <ScrollView
        contentContainerStyle={{ paddingTop: p.top ?? 0, paddingBottom: insets.bottom + 32 }}
        showsVerticalScrollIndicator={false}
      >
        {/* Its color's light around the face, faint (rule 9: almost no color on the stage). */}
        <View pointerEvents="none" style={styles.ambient}>
          <Svg width="100%" height="100%">
            <Defs>
              <RadialGradient id="amb" cx="50%" cy="50%" rx="50%" ry="50%">
                <Stop offset="0" stopColor={glow} stopOpacity={0.1} />
                <Stop offset="1" stopColor={glow} stopOpacity={0} />
              </RadialGradient>
            </Defs>
            <Rect x="0" y="0" width="100%" height="100%" fill="url(#amb)" />
          </Svg>
        </View>
        <View style={styles.prof}>
          <View style={styles.face}>
            <AgentAvatar
              agent={p.doug ? { ...p.face.look, builtin: "right_hand" } : p.face.look}
              size={FACE}
              mode={p.face.mode}
              estado={p.face.estado}
              name={p.name}
              radius={26}
              {...(p.face.expression ? { expression: p.face.expression } : {})}
            />
          </View>
          <RNText
            accessibilityRole="header"
            maxFontSizeMultiplier={CHROME_MAX_SCALE}
            style={[styles.name, { color: ink.ink }]}
          >
            {p.name}
          </RNText>
          {p.what ? (
            <RNText numberOfLines={2} style={[styles.role, { color: ink.ink2 }]}>
              {p.what}
            </RNText>
          ) : null}
          {p.state ? (
            <View style={styles.now}>
              <View style={[styles.dot, { backgroundColor: dot }]} />
              <RNText numberOfLines={1} style={[styles.nowText, { color: ink.ink2 }]}>
                {p.state.text}
              </RNText>
            </View>
          ) : null}
          {p.talk || call ? (
            <View style={styles.head}>
              {p.talk ? (
                <Button
                  variant="primary"
                  glow
                  label={p.talk.label}
                  disabled={p.talk.disabled}
                  onPress={p.talk.onPress}
                />
              ) : null}
              {call ? (
                <Button variant="secondary" label={call.label} disabled={call.disabled} onPress={call.onPress} />
              ) : null}
            </View>
          ) : null}
        </View>
        <View style={styles.sections}>
          {p.note}
          {p.menu
            ? p.menu
                .filter((s) => s.rows.length > 0)
                .map((s) => (
                  <View key={s.key} style={styles.menuGroup}>
                    {s.label ? (
                      <RNText accessibilityRole="header" style={[styles.menuLabel, { color: ink.ink3 }]}>
                        {s.label}
                      </RNText>
                    ) : null}
                    <GlassMenu>
                      {s.rows.map((r) => (
                        <GlassMenuRow
                          key={r.key}
                          strong
                          icon={r.icon}
                          label={r.label}
                          {...(r.sub ? { sub: r.sub } : {})}
                          {...(r.value ? { value: r.value } : {})}
                          {...(r.danger ? { danger: true } : {})}
                          {...(r.disabled ? { disabled: true } : {})}
                          {...(r.onPress ? { onPress: r.onPress } : {})}
                        />
                      ))}
                    </GlassMenu>
                  </View>
                ))
            : null}
          {!p.menu && p.apps ? (
            <>
              <RNText accessibilityRole="header" style={[styles.lbl, { color: ink.ink3 }]}>
                {t("mobile.vidro.places.canUse")}
              </RNText>
              {p.apps.length === 0 ? (
                <GlassMenu>
                  <GlassMenuRow
                    key="none"
                    label={t("agentPage.overview.noConnectors")}
                    {...(p.onConnectApps ? { onPress: p.onConnectApps, value: t("simpleMode.agent.connect") } : {})}
                  />
                </GlassMenu>
              ) : (
                <GlassMenu>
                  {p.apps.map((app) => (
                    <GlassMenuRow
                      key={app.key}
                      leading={app.logo}
                      label={app.label}
                      {...(app.sub ? { sub: app.sub } : {})}
                      {...(app.onToggle
                        ? { toggle: app.on, onPress: app.onToggle, disabled: app.busy === true }
                        : { value: app.on ? t("mobile.vidro.places.on") : t("mobile.vidro.places.off") })}
                    />
                  ))}
                </GlassMenu>
              )}
            </>
          ) : null}
          {!p.menu && p.how && p.how.length > 0 ? (
            <>
              <RNText accessibilityRole="header" style={[styles.lbl, { color: ink.ink3 }]}>
                {t("mobile.vidro.places.howItWorks")}
              </RNText>
              <GlassMenu>
                {p.how.map((h) => (
                  <GlassMenuRow
                    key={h.key}
                    label={h.label}
                    {...(h.value ? { value: h.value } : {})}
                    {...(h.sub ? { sub: h.sub } : {})}
                    {...(h.onPress ? { onPress: h.onPress } : {})}
                  />
                ))}
              </GlassMenu>
            </>
          ) : null}
          {p.simple ? null : (
            // The mock's profile is all there is by default; with Modo Dev on, the rest of the page follows (its
            // tasks, settings, month, who it answers to, its day).
            <Rest p={p} simple={false} />
          )}
        </View>
      </ScrollView>
      {p.header}
    </View>
  );
}

/**
 * Everything under the name: with every option shown, all of it; in simple mode, under "Avançado", all but what the
 * four blocks already say (what it may use, its month).
 */
function Rest({ p, simple }: { p: ProfileViewProps; simple: boolean }) {
  const { t } = useTranslation();
  const c = useColors();
  const extra = p.uses ? p.uses.length - TAGS_SHOWN : 0;
  return (
    <>
      <View style={styles.acts}>
        {/* Ligar is beside Conversar under the name: the rest of its ways here (Tarefas, Ajustes). */}
        {p.actions
          .filter((a) => a.key !== "call")
          .map((a) => (
            <PressScale
              key={a.key}
              onPress={a.onPress}
              disabled={a.disabled}
              accessibilityRole="button"
              accessibilityLabel={a.label}
              style={[styles.act, a.disabled ? styles.off : null]}
            >
              <GlassCard kind="clear" radius={22} style={styles.actIn}>
                <Icon name={a.icon} size={20} color={c.ink} />
                <RNText numberOfLines={1} style={[styles.actText, { color: c.ink }]}>
                  {a.label}
                </RNText>
              </GlassCard>
            </PressScale>
          ))}
      </View>

      {(simple ? p.reportsTo : (p.uses && !p.apps) || p.month || p.reportsTo) ? (
        <GlassCard radius={22} style={styles.box}>
          {p.uses && !simple && !p.apps ? (
            <Line label={t("mobile.agentLite.uses")} first>
              <View style={styles.tags}>
                {p.uses.length === 0 ? (
                  <RNText style={[styles.lineText, { color: c.muted }]}>{t("mobile.agentLite.usesNone")}</RNText>
                ) : (
                  p.uses.slice(0, TAGS_SHOWN).map((u) => <Tag key={u} label={u} />)
                )}
                {extra > 0 ? <Tag label={`+${extra}`} /> : null}
              </View>
            </Line>
          ) : null}
          {p.month && !simple ? (
            <Line label={t("mobile.agentLite.month")} first={!p.uses || Boolean(p.apps)} onPress={p.month.onPress}>
              <View style={styles.monthRow}>
                <View style={[styles.track, { backgroundColor: c.plate }]}>
                  <View
                    style={[
                      styles.fill,
                      {
                        width: `${Math.max(0, Math.min(100, p.month.percent))}%`,
                        backgroundColor: p.month.percent >= 90 ? c.amber : c.green,
                      },
                    ]}
                  />
                </View>
                <RNText style={[styles.percent, { color: c.ink }]}>{p.month.text}</RNText>
              </View>
            </Line>
          ) : null}
          {p.reportsTo ? (
            <Line label={t("mobile.agentLite.reportsTo")} first={simple || ((!p.uses || Boolean(p.apps)) && !p.month)}>
              {"none" in p.reportsTo ? (
                <RNText style={[styles.lineText, { color: c.muted }]}>{p.reportsTo.none}</RNText>
              ) : (
                <View style={styles.tags}>
                  <Tag
                    label={p.reportsTo.name}
                    leading={<AgentAvatar agent={p.reportsTo.look} size={18} name={p.reportsTo.name} />}
                  />
                </View>
              )}
            </Line>
          ) : null}
        </GlassCard>
      ) : null}

      <RNText accessibilityRole="header" style={[styles.section, { color: c.ink }]}>
        {t("common.today")}
      </RNText>
      <GlassCard radius={22} style={styles.box}>
        {p.today.length === 0 ? (
          <View style={[styles.line, styles.first]}>
            <RNText style={[styles.lineText, { color: c.muted }]}>{p.todayEmpty}</RNText>
          </View>
        ) : (
          p.today.map((d, i) => (
            <Pressable
              key={d.key}
              onPress={d.onPress}
              disabled={!d.onPress}
              accessibilityRole={d.onPress ? "button" : undefined}
              accessibilityLabel={`${d.title}, ${d.sub}`}
              style={({ pressed }) => [
                styles.line,
                styles.todayLine,
                i === 0 ? styles.first : { borderTopColor: c.line },
                pressed ? styles.pressed : null,
              ]}
            >
              <View style={[styles.tick, pill(c)]}>
                <Icon name={d.icon} size={16} color={c.ink} />
              </View>
              <View style={styles.grow}>
                <RNText numberOfLines={2} style={[styles.todayTitle, { color: c.ink }]}>
                  {d.title}
                </RNText>
                <RNText numberOfLines={1} style={[styles.todaySub, { color: d.waiting ? c.amberInk : c.muted }]}>
                  {d.sub}
                </RNText>
              </View>
            </Pressable>
          ))
        )}
      </GlassCard>
    </>
  );
}

/** Lines of the instructions shown before a tap shows them whole. */
const _DOES_LINES = 6;

function Line({
  label,
  first,
  onPress,
  children,
}: {
  label: string;
  first?: boolean;
  onPress?: (() => void) | undefined;
  children: ReactNode;
}) {
  const c = useColors();
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : undefined}
      style={({ pressed }) => [
        styles.line,
        first ? styles.first : { borderTopColor: c.line },
        pressed ? styles.pressed : null,
      ]}
    >
      <RNText numberOfLines={1} style={[styles.lineLabel, { color: c.muted }]}>
        {label}
      </RNText>
      <View style={styles.grow}>{children}</View>
    </Pressable>
  );
}

function Tag({ label, leading }: { label: string; leading?: ReactNode }) {
  const c = useColors();
  return (
    <View style={[styles.tag, pill(c)]}>
      {leading}
      <RNText numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE} style={[styles.tagText, { color: c.ink }]}>
        {label}
      </RNText>
    </View>
  );
}

/** `#RRGGBB` at an opacity (anything else as it is). */
export function withOpacity(hex: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m?.[1]) return hex;
  const n = Number.parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

type Colors = ReturnType<typeof useColors>;

/** The identity's small glass piece: a faint fill, its 1-point edge, the lit top line. */
export const pill = (c: Colors): StyleProp<ViewStyle> => ({
  backgroundColor: c.plate,
  borderWidth: 1,
  borderColor: c.glassEdge,
  borderTopColor: c.glassTop,
});

/** A card on the stage: one step up, its edge lit on top as the redesign's glass rim (a border, never a shadow). */
export const card = (c: Colors): StyleProp<ViewStyle> => ({
  backgroundColor: c.raised,
  borderWidth: 1,
  borderColor: c.glassEdge,
  borderTopColor: c.glassTop,
});

const styles = StyleSheet.create({
  screen: { flex: 1 },
  ambient: { position: "absolute", left: "50%", top: 0, width: 440, height: 380, marginLeft: -220 },
  // 16 from the sides; the face 4 under the bar.
  prof: { alignItems: "center", paddingHorizontal: SCREEN_X, paddingTop: 6, paddingBottom: 14 },
  face: { width: FACE, height: FACE },
  name: { fontFamily: DB_FONTES.titulo800, fontSize: 24, lineHeight: 30, letterSpacing: -0.6, marginTop: 12 },
  role: { fontFamily: DB_FONTES.texto400, fontSize: 14, lineHeight: 20, marginTop: 2, textAlign: "center" },
  now: { marginTop: 6, flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" },
  // Conversar and Ligar under the name, 8 apart.
  head: { flexDirection: "row", gap: 8, marginTop: 14 },
  sections: { paddingHorizontal: 16, gap: 10, paddingTop: 8 },
  menuGroup: { gap: 8 },
  menuLabel: {
    fontFamily: DB_FONTES.texto500,
    fontSize: 13,
    lineHeight: 18,
    paddingHorizontal: 6,
    paddingTop: 6,
  },
  lbl: {
    fontFamily: DB_FONTES.texto500,
    fontSize: 10.5,
    lineHeight: 14,
    letterSpacing: 1.4,
    textTransform: "uppercase",
    paddingHorizontal: 6,
    paddingTop: 4,
  },
  dot: { width: 7, height: 7, borderRadius: 4 },
  nowText: { fontFamily: DB_FONTES.texto500, fontSize: 13, lineHeight: 18, flexShrink: 1 },
  acts: { flexDirection: "row", gap: 10, marginTop: 4, alignSelf: "stretch" },
  act: { flex: 1, height: 64, borderRadius: 22 },
  actIn: { flex: 1, alignItems: "center", justifyContent: "center", gap: 5 },
  actText: { fontFamily: DB_FONTES.texto500, fontSize: 12.5, lineHeight: 16 },
  off: { opacity: 0.5 },
  box: { alignSelf: "stretch", marginTop: 2, paddingHorizontal: 16, paddingVertical: 6 },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 52,
    paddingVertical: 8,
    borderTopWidth: StyleSheet.hairlineWidth * 2,
  },
  first: { borderTopWidth: 0 },
  pressed: { opacity: 0.6 },
  lineLabel: { fontFamily: DB_FONTES.texto500, fontSize: 14, lineHeight: 20, width: 86 },
  lineText: { fontFamily: DB_FONTES.texto400, fontSize: 14, lineHeight: 20 },
  grow: { flex: 1, minWidth: 0 },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  tag: { height: 28, paddingHorizontal: 10, borderRadius: 999, flexDirection: "row", alignItems: "center", gap: 6 },
  tagText: { fontFamily: DB_FONTES.texto500, fontSize: 12.5, lineHeight: 16 },
  monthRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  // Simple mode's blocks: 16 inside, 12 apart, the title and its action on one line (`ACT_LINE`'s 32 small button).
  aiLine: { flexDirection: "row", alignItems: "center", gap: 8 },
  track: { flex: 1, height: 8, borderRadius: 999, overflow: "hidden" },
  fill: { height: "100%", borderRadius: 999 },
  percent: { fontFamily: DB_FONTES.texto600, fontSize: 13, lineHeight: 18 },
  section: {
    alignSelf: "stretch",
    fontFamily: DB_FONTES.titulo700,
    fontSize: 16,
    lineHeight: 22,
    paddingTop: 10,
    paddingHorizontal: 6,
  },
  todayLine: { minHeight: 52, paddingVertical: 6 },
  tick: { width: 32, height: 32, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  todayTitle: { fontFamily: DB_FONTES.texto500, fontSize: 14.5, lineHeight: 18 },
  todaySub: { fontFamily: DB_FONTES.texto400, fontSize: 12.5, lineHeight: 16 },
});
