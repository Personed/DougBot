import type { BlockChange, useBlockValues } from "@talos/client";
import type { BlockViewPart, ChecklistStatus, StudioVoter } from "@talos/ui/blocks/spec";
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { type LayoutChangeEvent, Pressable, StyleSheet, TextInput, View } from "react-native";
import { openLink } from "@/lib/open-link";
import { Button, fieldText, haptics, Icon, IconButton, type IconName, Segmented, Sheet, Text, useTheme } from "@/ui";
import { calmCardSurface } from "../chat/bubble-glass";
import { MessageText } from "../chat/MessageText";
import { useColors } from "../shared/hooks";
import { tapHaptic } from "../shared/parts";
import { TextArea } from "../shared/TextArea";

export type MobileValues = ReturnType<typeof useBlockValues>;

export interface MobileSayContext {
  accent: string;
  accentInk: string;
  say: (key: string, text: string) => void;
  said: ReadonlySet<string>;
  busy: boolean;
}

const alpha = (hex: string, a: number) =>
  /^#[0-9a-f]{6}$/i.test(hex)
    ? `${hex}${Math.round(a * 255)
        .toString(16)
        .padStart(2, "0")}`
    : hex;

function Eye({ text }: { text: string }) {
  return (
    <Text variant="caption" tone="muted" style={styles.eyebrow}>
      {text.toUpperCase()}
    </Text>
  );
}

/** Stacked micro-avatars showing teammate picks/votes on collaborative studio parts. */
export function VoterStack({ voters, accent }: { voters: StudioVoter[]; accent: string }) {
  const c = useColors();
  if (voters.length === 0) return null;
  return (
    <View style={styles.voterRow} accessible accessibilityLabel={voters.map((v) => v.name).join(", ")}>
      {voters.slice(0, 4).map((v, i) => (
        <View
          key={v.id}
          style={[
            styles.voterBadge,
            {
              marginLeft: i > 0 ? -6 : 0,
              backgroundColor: alpha(accent, 0.28),
              borderColor: c.raised,
            },
          ]}
        >
          <Text variant="caption" style={styles.voterText}>
            {v.initials}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** Subtle attribution pill showing who changed a collaborative control last. */
export function ChangeNote({ change }: { change: BlockChange | undefined }) {
  if (!change?.name) return null;
  return (
    <Text variant="caption" tone="faint">
      {change.name}
    </Text>
  );
}

/** Weekly lineup (`Grade Semanal`) paired with 3x3 Instagram profile cover grid (`Raio-X 3x3`). */
export function ScheduleGridPart({
  part: p,
  values,
  copy,
}: {
  part: Extract<BlockViewPart, { kind: "schedule_grid" }>;
  values: MobileValues;
  copy: MobileSayContext;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const [mode, setMode] = useState<"week" | "grid">("week");
  const raw = values.state[p.stateKey];
  const stateObj =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const dayMap =
    typeof stateObj.days === "object" && stateObj.days !== null && !Array.isArray(stateObj.days)
      ? { ...(stateObj.days as Record<string, string>) }
      : {};
  const commitKey = `${p.key}.commit`;
  const commitSaid = copy.said.has(commitKey);

  const toggleItem = (id: string) => {
    haptics.selection();
    const cur = p.items.filter((x) => x.selected).map((x) => x.id);
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    values.set({ [p.stateKey]: { ...stateObj, selected: next } });
  };

  const shiftDay = (id: string, currentDay: string) => {
    if (p.days.length < 2) return;
    haptics.selection();
    const at = p.days.indexOf(currentDay);
    const nextDay = p.days[(at + 1) % p.days.length] ?? currentDay;
    values.set({ [p.stateKey]: { ...stateObj, days: { ...dayMap, [id]: nextDay } } });
  };

  const cycleCover = (idx: number) => {
    if (p.feedCovers.length < 2) return;
    haptics.selection();
    const ids = p.feedCovers.map((cover) => cover.id);
    const nextIdx = (idx + 1) % ids.length;
    const a = ids[idx];
    const b = ids[nextIdx];
    if (!a || !b) return;
    ids[idx] = b;
    ids[nextIdx] = a;
    values.set({ [p.stateKey]: { ...stateObj, order: ids } });
  };

  return (
    <View style={[styles.card, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
      <View style={styles.headCol}>
        <View style={styles.titleBlock}>
          {p.label ? <Eye text={p.label} /> : null}
          <Text variant="footnote" tone="faint">
            {mode === "week" ? p.words.selectedCount : `${p.account || "@marca"} · ${p.words.coversHint}`}
          </Text>
        </View>
        <Segmented
          items={[
            { key: "week", label: p.words.scheduleMode },
            { key: "grid", label: p.words.feedGridMode },
          ]}
          value={mode}
          onChange={(k) => setMode(k as "week" | "grid")}
          wide="fit"
        />
      </View>

      {mode === "week" ? (
        <View style={styles.listGap}>
          {p.items.map((item) => (
            <View
              key={item.id}
              style={[
                styles.rowCard,
                {
                  backgroundColor: c.raised,
                  borderColor: item.selected ? c.greenGlow : c.line,
                  opacity: item.selected ? 1 : 0.62,
                },
              ]}
            >
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: item.selected }}
                onPress={() => toggleItem(item.id)}
                style={styles.rowTapMain}
              >
                <View
                  style={[
                    styles.checkBox,
                    {
                      backgroundColor: item.selected ? c.green : "transparent",
                      borderColor: item.selected ? c.green : c.line2,
                    },
                  ]}
                >
                  {item.selected ? <Icon name="check" size={14} color={c.greenInk} /> : null}
                </View>
                <Text variant="footnote" style={[styles.bold, styles.dayCol]}>
                  {item.day}
                </Text>
                <View style={styles.flex}>
                  <Text variant="subhead" style={styles.semi}>
                    {item.title}
                  </Text>
                  {item.format || item.funnel || item.owner ? (
                    <Text variant="caption" tone="faint">
                      {[item.format, item.funnel, item.owner].filter(Boolean).join(" · ")}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
              {p.days.length >= 2 ? (
                <Button variant="ghost" size="sm" label={p.words.moveDay} onPress={() => shiftDay(item.id, item.day)} />
              ) : null}
            </View>
          ))}
        </View>
      ) : (
        <View style={styles.feedGrid}>
          {p.feedCovers.map((cover, idx) => (
            <Pressable
              key={cover.id}
              onPress={() => cycleCover(idx)}
              style={[
                styles.feedCell,
                {
                  backgroundColor: c.chosen,
                  borderColor: c.greenGlow,
                },
              ]}
            >
              <View style={[styles.feedBadge, { backgroundColor: c.green }]}>
                <Text variant="caption" style={[styles.bold, { color: c.greenInk }]}>
                  {p.words.newCoverTag} #{idx + 1}
                </Text>
              </View>
              <Text variant="caption" style={styles.bold} numberOfLines={3}>
                {cover.title}
              </Text>
              <Text variant="caption" tone="faint" numberOfLines={1}>
                {[cover.day, cover.format].filter(Boolean).join(" · ")}
              </Text>
            </Pressable>
          ))}
          {p.published.slice(0, Math.max(0, 9 - p.feedCovers.length)).map((pub, idx) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: published grid filler tiles keep array order
              key={idx}
              style={[styles.feedCell, { backgroundColor: c.raised, borderColor: c.line }]}
            >
              <Text variant="caption" tone="faint">
                {p.words.publishedTag}
              </Text>
              <Text variant="caption" tone="ink2" style={styles.semi} numberOfLines={3}>
                {pub.title}
              </Text>
              {pub.format ? (
                <Text variant="caption" tone="faint" numberOfLines={1}>
                  {pub.format}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      )}

      {p.commitSay ? (
        <Button
          variant={commitSaid ? "secondary" : "primary"}
          size="sm"
          wide
          icon={commitSaid ? "check" : undefined}
          label={commitSaid ? t("blocks.said") : p.commitLabel}
          disabled={commitSaid || copy.busy || p.selectedCount === 0}
          onPress={() => copy.say(commitKey, p.commitSay)}
        />
      ) : null}
    </View>
  );
}

/** Rosa proofing board on phone: variant selector, Safe Zone HUD overlay, and tap-to-drop revision pins. */
export function ArtReviewPart({
  part: p,
  values,
  copy,
}: {
  part: Extract<BlockViewPart, { kind: "art_review" }>;
  values: MobileValues;
  copy: MobileSayContext;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const [box, setBox] = useState({ width: 0, height: 0 });
  const raw = values.state[p.stateKey];
  const stateObj =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const approveKey = `${p.key}.approve`;
  const reviseKey = `${p.key}.revise`;
  const approveSaid = copy.said.has(approveKey);
  const reviseSaid = copy.said.has(reviseKey);

  const patch = (next: Record<string, unknown>) => values.set({ [p.stateKey]: { ...stateObj, ...next } });
  const lightArt = p.activeVariant.tone === "light" || p.activeVariant.tone === "warm";
  const artTextColor = lightArt ? "#161411" : "#f4f6ef";
  const aspect = p.ratio === "9:16" ? 9 / 15 : p.ratio === "1:1" ? 1 : 4 / 5;

  return (
    <View style={[styles.card, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
      <View style={styles.headCol}>
        <View style={styles.titleBlock}>
          {p.label ? <Eye text={p.label} /> : null}
          <Text variant="footnote" tone="faint">
            {p.words.tapPinHint}
          </Text>
        </View>
        <View style={styles.rowWrap}>
          <Segmented
            items={[
              { key: "4:5", label: p.words.ratio45 },
              { key: "9:16", label: p.words.ratio916 },
              { key: "1:1", label: p.words.ratio11 },
            ]}
            value={p.ratio}
            onChange={(v) => patch({ ratio: v })}
            wide="fit"
          />
          <Button
            variant={p.safeZone ? "primary" : "secondary"}
            size="sm"
            label={p.safeZone ? p.words.hideSafeZone : p.words.showSafeZone}
            onPress={() => {
              haptics.selection();
              patch({ safeZone: !p.safeZone });
            }}
          />
        </View>
      </View>

      {p.variants.length > 1 ? (
        <View style={styles.rowWrap}>
          {p.variants.map((v) => {
            const on = v.id === p.activeVariantId;
            return (
              <Pressable
                key={v.id}
                onPress={() => {
                  haptics.selection();
                  patch({ variant: v.id });
                }}
                style={[
                  styles.chip,
                  { backgroundColor: on ? c.chosen : c.raised, borderColor: on ? c.greenGlow : c.line2 },
                ]}
              >
                <Text variant="caption" style={[styles.bold, { color: on ? c.ink : c.muted }]}>
                  {v.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <Pressable
        onLayout={(e: LayoutChangeEvent) =>
          setBox({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })
        }
        onPress={(e) => {
          if (!box.width || !box.height) return;
          haptics.selection();
          const x = Math.max(5, Math.min(95, Math.round((e.nativeEvent.locationX / box.width) * 100)));
          const y = Math.max(5, Math.min(95, Math.round((e.nativeEvent.locationY / box.height) * 100)));
          const next = [...p.pins, { x, y, note: `Ponto ${x}%, ${y}%` }].slice(-12);
          patch({ pins: next });
        }}
        style={[
          styles.artStage,
          {
            aspectRatio: aspect,
            backgroundColor: lightArt ? "#ebe2cf" : "#151815",
            borderColor: c.line2,
          },
        ]}
      >
        <LinearGradient
          pointerEvents="none"
          colors={[alpha(copy.accent, lightArt ? 0.16 : 0.34), alpha(copy.accent, 0)]}
          start={{ x: 0.2, y: 0 }}
          end={{ x: 0.8, y: 0.9 }}
          style={StyleSheet.absoluteFill}
        />
        {p.activeVariant.image ? (
          <Image source={{ uri: p.activeVariant.image }} style={StyleSheet.absoluteFill} contentFit="cover" />
        ) : null}
        <View style={styles.artCopy}>
          {p.activeVariant.eyebrow ? (
            <Text variant="caption" style={[styles.bold, { color: artTextColor, opacity: 0.8 }]}>
              {p.activeVariant.eyebrow.toUpperCase()}
            </Text>
          ) : null}
          {p.activeVariant.title ? (
            <Text variant="title2" style={[styles.bold, { color: artTextColor }]}>
              {p.activeVariant.title}
            </Text>
          ) : null}
          {p.activeVariant.sub ? (
            <Text variant="footnote" style={{ color: artTextColor, opacity: 0.86 }}>
              {p.activeVariant.sub}
            </Text>
          ) : null}
        </View>
        {p.safeZone ? (
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <View style={[styles.szBand, styles.szTop]}>
              <Text variant="caption" style={styles.szText}>
                {p.words.safeZoneTop}
              </Text>
            </View>
            <View style={[styles.szBand, styles.szRight]}>
              <Text variant="caption" style={styles.szText}>
                {p.words.safeZoneRight}
              </Text>
            </View>
            <View style={[styles.szBand, styles.szBot]}>
              <Text variant="caption" style={styles.szText}>
                {p.words.safeZoneBottom}
              </Text>
            </View>
          </View>
        ) : null}
        {p.pins.map((pin, idx) => (
          <View
            // biome-ignore lint/suspicious/noArrayIndexKey: numbered pins match visual index order
            key={idx}
            pointerEvents="none"
            style={[
              styles.pinBadge,
              {
                left: `${pin.x}%`,
                top: `${pin.y}%`,
                backgroundColor: c.green,
              },
            ]}
          >
            <Text variant="caption" style={[styles.bold, { color: c.greenInk }]}>
              {idx + 1}
            </Text>
          </View>
        ))}
      </Pressable>

      <View style={styles.listGap}>
        {p.pins.length === 0 ? (
          <Text variant="footnote" tone="faint">
            {p.words.noPinsHint}
          </Text>
        ) : (
          p.pins.map((pin, idx) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: ordered revision pins match markers
              key={idx}
              style={[styles.pinNoteRow, { backgroundColor: c.raised, borderColor: c.line }]}
            >
              <Text variant="caption" style={[styles.bold, { color: copy.accentInk }]}>
                #{idx + 1}
              </Text>
              <Text variant="footnote" style={styles.flex}>
                {pin.note}
              </Text>
            </View>
          ))
        )}
        <View style={styles.rowWrap}>
          {p.words.quickPins.map((qp) => (
            <Button
              key={qp}
              variant="ghost"
              size="sm"
              label={`+ ${qp}`}
              onPress={() => {
                haptics.selection();
                patch({ pins: [...p.pins, { x: 42, y: Math.min(82, 26 + p.pins.length * 14), note: qp }].slice(-12) });
              }}
            />
          ))}
          {p.pins.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              label={p.words.clearPins}
              onPress={() => {
                tapHaptic();
                patch({ pins: [] });
              }}
            />
          ) : null}
        </View>
      </View>

      <View style={styles.actionRow}>
        <View style={styles.flex}>
          <Button
            variant="secondary"
            size="sm"
            wide
            icon={reviseSaid ? "check" : "pin"}
            label={reviseSaid ? t("blocks.said") : p.reviseLabel}
            disabled={reviseSaid || copy.busy}
            onPress={() => copy.say(reviseKey, p.reviseSay)}
          />
        </View>
        <View style={styles.flex}>
          <Button
            variant={approveSaid ? "secondary" : "primary"}
            size="sm"
            wide
            icon={approveSaid ? "check" : undefined}
            label={approveSaid ? t("blocks.said") : p.approveLabel}
            disabled={approveSaid || copy.busy}
            onPress={() => copy.say(approveKey, p.approveSay)}
          />
        </View>
      </View>
    </View>
  );
}

/** Meta / Instagram / Google / LinkedIn sponsored creative preview paired with formula metrics. */
export function AdPreviewPart({ part: p }: { part: Extract<BlockViewPart, { kind: "ad_preview" }> }) {
  const c = useColors();
  return (
    <View style={[styles.card, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
      <View style={styles.rowBetween}>
        <View style={styles.adAccount}>
          <View style={[styles.avaDot, { backgroundColor: c.line2 }]} />
          <Text variant="footnote" style={styles.bold}>
            {p.account}
          </Text>
        </View>
        <Text variant="caption" tone="faint">
          {p.badge}
        </Text>
      </View>
      <View style={styles.adStage}>
        {p.format ? (
          <Text variant="caption" style={styles.adMuted}>
            {p.format.toUpperCase()}
          </Text>
        ) : null}
        <Text variant="subhead" style={[styles.bold, styles.adInk]}>
          {p.headline}
        </Text>
        {p.body ? (
          <Text variant="footnote" style={styles.adBody}>
            {p.body}
          </Text>
        ) : null}
        {p.art ? (
          <Text variant="caption" style={styles.adMuted}>
            {p.art}
          </Text>
        ) : null}
      </View>
      {p.metrics.length > 0 ? (
        <View style={styles.metricGrid}>
          {p.metrics.map((m) => (
            <View key={m.label} style={[styles.metricBox, { backgroundColor: c.raised, borderColor: c.line }]}>
              <Text variant="caption" tone="faint">
                {m.label}
              </Text>
              <Text variant="subhead" style={styles.bold}>
                {m.text}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      <View style={styles.rowBetween}>
        <Text variant="caption" tone="faint">
          {p.platform.toUpperCase()}
        </Text>
        <View style={[styles.pillTag, { backgroundColor: c.chosen, borderColor: c.greenGlow }]}>
          <Text variant="caption" style={[styles.bold, { color: c.greenText }]}>
            {p.cta}
          </Text>
        </View>
      </View>
    </View>
  );
}

const DRAFT_ICON: Record<Extract<BlockViewPart, { kind: "channel_draft" }>["channel"], IconName> = {
  email: "mail",
  linkedin: "globe",
  whatsapp: "chat",
  instagram: "camera",
  slack: "hash",
};

/** Editable outbound message preview formatted by channel (`email`, `linkedin`, `whatsapp`, `instagram`, `slack`). */
export function ChannelDraftPart({
  part: p,
  values,
  copy,
}: {
  part: Extract<BlockViewPart, { kind: "channel_draft" }>;
  values: MobileValues;
  copy: MobileSayContext;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const { scheme } = useTheme();
  const surface = calmCardSurface(scheme);
  const [editing, setEditing] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const raw = values.state[p.stateKey];
  const stateObj =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const sendKey = `${p.key}.send`;
  const sent = copy.said.has(sendKey);
  const patch = (next: Record<string, unknown>) => values.set({ [p.stateKey]: { ...stateObj, ...next } });
  const hasMeta = Boolean(p.from || p.to || p.subject || p.attachment);

  return (
    <View style={[styles.draftCard, { backgroundColor: surface.cardBg, ...surface.cardRim }]}>
      <View pointerEvents="none" style={[styles.draftAccent, { backgroundColor: c.greenGlow }]} />
      <View style={[styles.draftHead, { borderBottomColor: c.line }]}>
        <View style={styles.rowWrap}>
          <View style={[styles.draftIconBox, { backgroundColor: surface.chipBg, borderColor: c.greenGlow }]}>
            <Icon name={DRAFT_ICON[p.channel]} size={13} color={c.greenText} />
          </View>
          <Text variant="footnote" style={styles.bold}>
            {p.channelLabel}
          </Text>
        </View>
        <View
          style={[styles.pillTag, { backgroundColor: p.edited ? c.chosen : surface.chipBg, borderColor: c.greenGlow }]}
        >
          <Text variant="caption" style={[styles.semi, { color: c.greenText }]}>
            {p.edited ? p.words.edited : p.words.draftBadge}
          </Text>
        </View>
      </View>

      {hasMeta ? (
        <View style={[styles.draftMeta, { borderBottomColor: c.line }]}>
          {p.from ? (
            <View style={styles.draftMetaRow}>
              <Text variant="caption" tone="faint" style={styles.draftMetaKey}>
                {p.words.fromLabel}
              </Text>
              <View style={[styles.pillTag, { backgroundColor: surface.chipBg, borderColor: surface.chipBorder }]}>
                <Text variant="caption" tone="ink" numberOfLines={1}>
                  {p.from}
                </Text>
              </View>
            </View>
          ) : null}
          {p.to ? (
            <View style={styles.draftMetaRow}>
              <Text variant="caption" tone="faint" style={styles.draftMetaKey}>
                {p.words.toLabel}
              </Text>
              <View style={[styles.pillTag, { backgroundColor: surface.chipBg, borderColor: surface.chipBorder }]}>
                <Text variant="caption" tone="ink" numberOfLines={1}>
                  {p.to}
                </Text>
              </View>
            </View>
          ) : null}
          {p.attachment ? (
            <View style={styles.draftMetaRow}>
              <Text variant="caption" tone="faint" style={styles.draftMetaKey}>
                {p.words.attachmentPrefix}
              </Text>
              <View style={[styles.pillTag, { backgroundColor: surface.chipBg, borderColor: surface.chipBorder }]}>
                <Icon name="file" size={11} color={c.muted} />
                <Text variant="caption" tone="ink2" numberOfLines={1}>
                  {p.attachment}
                </Text>
              </View>
            </View>
          ) : null}
          {p.subject ? (
            <Text variant="subhead" tone="ink" style={[styles.bold, styles.draftSubject]}>
              {p.subject}
            </Text>
          ) : null}
        </View>
      ) : null}

      {p.tones.length > 0 ? (
        <View style={[styles.rowWrap, styles.draftToneRow]}>
          {p.tones.map((tone, idx) => {
            const on = p.activeTone === idx;
            return (
              <Pressable
                key={tone.label}
                onPress={() => {
                  haptics.selection();
                  values.set({
                    [p.stateKey]: {
                      tone: idx,
                      text: tone.text,
                      ...(tone.subject ? { subject: tone.subject } : {}),
                    },
                  });
                }}
                style={[
                  styles.chip,
                  {
                    backgroundColor: on ? c.chosen : surface.chipBg,
                    borderColor: on ? c.greenGlow : surface.chipBorder,
                  },
                ]}
              >
                <Text variant="caption" style={[styles.semi, { color: on ? c.ink : c.muted }]}>
                  {p.words.tonePrefix}: {tone.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      <View style={styles.draftBodyWrap}>
        <MessageText body={p.text} small selectable={false} />
      </View>

      <View style={styles.draftFoot}>
        <Button
          variant={sent ? "secondary" : "primary"}
          size="md"
          wide
          icon={sent ? "check" : undefined}
          label={sent ? t("blocks.said") : p.approveLabel}
          disabled={sent || copy.busy || !p.text.trim()}
          onPress={() => copy.say(sendKey, p.approveSay)}
        />
        {p.editable || p.text.trim() ? (
          <View style={styles.draftSecondaryRow}>
            {p.editable ? (
              <View style={styles.flex}>
                <Button
                  variant="secondary"
                  size="sm"
                  wide
                  icon="pen"
                  label={p.words.edit}
                  onPress={() => {
                    tapHaptic();
                    setEditing(true);
                  }}
                />
              </View>
            ) : null}
            {p.text.trim() ? (
              <View style={styles.flex}>
                <Button
                  variant="secondary"
                  size="sm"
                  wide
                  icon={copied ? "check" : "copy"}
                  label={copied ? t("common.copied") : t("common.copy")}
                  onPress={() => {
                    const full = p.subject ? `${p.subject}\n\n${p.text}` : p.text;
                    void Clipboard.setStringAsync(full).then(() => {
                      haptics.success();
                      setCopied(true);
                    });
                  }}
                />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      <Sheet open={editing && p.editable} onClose={() => setEditing(false)} solid>
        <View style={styles.draftSheetHead}>
          <Text variant="body" style={styles.bold}>
            {p.words.edit}
          </Text>
          <View style={styles.draftSheetClose}>
            <IconButton icon="x" plate label={t("mobile.common.close")} onPress={() => setEditing(false)} />
          </View>
        </View>
        <View style={styles.draftSheetForm}>
          {p.channel === "email" || p.baseSubject ? (
            <View style={styles.draftSheetField}>
              <Text variant="footnote" tone="muted">
                {p.words.subjectLabel}
              </Text>
              <TextInput
                value={p.subject}
                maxLength={180}
                onChangeText={(subject) => patch({ subject })}
                placeholder={p.words.subjectLabel}
                placeholderTextColor={c.faint}
                keyboardAppearance={scheme}
                style={[
                  styles.input,
                  fieldText("body"),
                  { color: c.ink, backgroundColor: c.raised, borderColor: c.line2 },
                ]}
              />
            </View>
          ) : null}
          <TextArea
            value={p.text}
            onChangeText={(text) => patch({ text })}
            minHeight={132}
            maxHeight={260}
            limit={{ max: 2000 }}
            accessibilityLabel={p.words.edit}
          />
          <View style={styles.draftSheetActions}>
            {p.edited ? (
              <View style={styles.flex}>
                <Button
                  variant="secondary"
                  size="md"
                  wide
                  label={p.words.reset}
                  onPress={() => {
                    tapHaptic();
                    values.set({ [p.stateKey]: null });
                    setEditing(false);
                  }}
                />
              </View>
            ) : null}
            <View style={styles.flex}>
              <Button variant="primary" size="md" wide label={p.words.doneEditing} onPress={() => setEditing(false)} />
            </View>
          </View>
        </View>
      </Sheet>
    </View>
  );
}

/** Post-meeting summary decisions + action items with inline tappable owner & due-date cyclers. */
export function MeetingActionsPart({
  part: p,
  values,
  copy,
}: {
  part: Extract<BlockViewPart, { kind: "meeting_actions" }>;
  values: MobileValues;
  copy: MobileSayContext;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const raw = values.state[p.stateKey];
  const stateObj =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const overrides =
    typeof stateObj.overrides === "object" && stateObj.overrides !== null && !Array.isArray(stateObj.overrides)
      ? { ...(stateObj.overrides as Record<string, { owner?: string; due?: string }>) }
      : {};
  const commitKey = `${p.key}.commit`;
  const committed = copy.said.has(commitKey);

  const toggle = (id: string) => {
    haptics.selection();
    const cur = p.items.filter((x) => x.selected).map((x) => x.id);
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    values.set({ [p.stateKey]: { ...stateObj, selected: next } });
  };

  const cycleOwner = (id: string, cur: string) => {
    if (p.owners.length === 0) return;
    haptics.selection();
    const next = p.owners[(p.owners.indexOf(cur) + 1) % p.owners.length] ?? cur;
    values.set({
      [p.stateKey]: { ...stateObj, overrides: { ...overrides, [id]: { ...overrides[id], owner: next } } },
    });
  };

  const cycleDue = (id: string, cur: string) => {
    if (p.dates.length === 0) return;
    haptics.selection();
    const next = p.dates[(p.dates.indexOf(cur) + 1) % p.dates.length] ?? cur;
    values.set({
      [p.stateKey]: { ...stateObj, overrides: { ...overrides, [id]: { ...overrides[id], due: next } } },
    });
  };

  return (
    <View style={[styles.card, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
      {p.label || p.duration ? (
        <View style={styles.rowBetween}>
          <View style={styles.flex}>{p.label ? <Eye text={p.label} /> : null}</View>
          {p.duration ? (
            <View style={[styles.pillTag, { backgroundColor: c.raised, borderColor: c.line2 }]}>
              <Text variant="caption" tone="muted">
                {p.duration}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      {p.decisions.length > 0 ? (
        <View style={styles.listGap}>
          <Eye text={p.words.decisionsLabel} />
          <View style={styles.rowWrap}>
            {p.decisions.map((d) => (
              <View key={d} style={[styles.pillTag, { backgroundColor: c.raised, borderColor: c.line }]}>
                <Text variant="caption" tone="ink2">
                  {d}
                </Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      <View style={styles.listGap}>
        {p.items.map((item) => (
          <View
            key={item.id}
            style={[
              styles.meetRow,
              {
                backgroundColor: c.raised,
                borderColor: item.selected ? c.greenGlow : c.line,
                opacity: item.selected ? 1 : 0.6,
              },
            ]}
          >
            <Pressable
              accessibilityRole="checkbox"
              accessibilityState={{ checked: item.selected }}
              onPress={() => toggle(item.id)}
              style={styles.rowTapMain}
            >
              <View
                style={[
                  styles.checkBox,
                  {
                    backgroundColor: item.selected ? c.green : "transparent",
                    borderColor: item.selected ? c.green : c.line2,
                  },
                ]}
              >
                {item.selected ? <Icon name="check" size={14} color={c.greenInk} /> : null}
              </View>
              <Text variant="subhead" style={[styles.semi, styles.flex]}>
                {item.text}
              </Text>
            </Pressable>
            <View style={styles.rowWrap}>
              {p.owners.length > 0 ? (
                <Pressable
                  onPress={() => cycleOwner(item.id, item.owner)}
                  style={[styles.chip, { backgroundColor: c.sunken, borderColor: c.line2 }]}
                >
                  <Text variant="caption" style={styles.semi}>
                    @{item.owner || p.owners[0]}
                  </Text>
                </Pressable>
              ) : null}
              {p.dates.length > 0 ? (
                <Pressable
                  onPress={() => cycleDue(item.id, item.due)}
                  style={[styles.chip, { backgroundColor: c.sunken, borderColor: c.line2 }]}
                >
                  <Text variant="caption" tone="muted">
                    {item.due || p.dates[0]}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ))}
      </View>

      <Button
        variant={committed ? "secondary" : "primary"}
        size="sm"
        wide
        icon={committed ? "check" : undefined}
        label={committed ? t("blocks.said") : p.commitLabel}
        disabled={committed || copy.busy || p.selectedCount === 0}
        onPress={() => copy.say(commitKey, p.commitSay)}
      />
    </View>
  );
}

/** Modular scope/deliverable switches feeding compute formulas cleanly. */
export function ScopeBuilderPart({
  part: p,
  values,
}: {
  part: Extract<BlockViewPart, { kind: "scope_builder" }>;
  values: MobileValues;
}) {
  const c = useColors();
  const toggle = (id: string) => {
    haptics.selection();
    const next = p.selectedIds.includes(id) ? p.selectedIds.filter((x) => x !== id) : [...p.selectedIds, id];
    values.set({ [p.stateKey]: next });
  };

  return (
    <View style={[styles.card, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
      <View style={styles.rowBetween}>
        <View style={styles.flex}>{p.label ? <Eye text={p.label} /> : null}</View>
        <View style={[styles.pillTag, { backgroundColor: c.raised, borderColor: c.line2 }]}>
          <Text variant="caption" tone="muted">
            {p.words.includedModules}
          </Text>
        </View>
      </View>
      <View style={styles.listGap}>
        {p.items.map((item) => (
          <Pressable
            key={item.id}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: item.selected }}
            onPress={() => toggle(item.id)}
            style={[
              styles.rowCard,
              {
                backgroundColor: c.raised,
                borderColor: item.selected ? c.greenGlow : c.line,
                opacity: item.selected ? 1 : 0.65,
              },
            ]}
          >
            <View
              style={[
                styles.checkBox,
                {
                  backgroundColor: item.selected ? c.green : "transparent",
                  borderColor: item.selected ? c.green : c.line2,
                },
              ]}
            >
              {item.selected ? <Icon name="check" size={14} color={c.greenInk} /> : null}
            </View>
            <View style={styles.flex}>
              <Text variant="subhead" style={styles.semi}>
                {item.title}
              </Text>
              {item.desc ? (
                <Text variant="caption" tone="faint">
                  {item.desc}
                </Text>
              ) : null}
            </View>
            <Text variant="footnote" style={styles.bold}>
              {item.shownPrice}
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={[styles.totalRow, { borderTopColor: c.line }]}>
        <Text variant="footnote" tone="muted">
          {p.words.subtotalLabel}
        </Text>
        <Text variant="title2" style={styles.bold}>
          {p.shownSubtotal}
        </Text>
      </View>
    </View>
  );
}

/** A/B or before/after comparison stacked cleanly on phone screens. */
export function ComparePart({
  part: p,
  values,
  copy,
}: {
  part: Extract<BlockViewPart, { kind: "compare" }>;
  values: MobileValues;
  copy: MobileSayContext;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const chooseKey = `${p.key}.choose`;
  const chose = copy.said.has(chooseKey);
  const sides = [p.left, p.right];

  return (
    <View style={[styles.card, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
      {p.label ? <Eye text={p.label} /> : null}
      <View style={styles.listGap}>
        {sides.map((side) => {
          const picked = p.selected === side.id;
          const content = (
            <View style={styles.listGap}>
              <View style={styles.rowBetween}>
                <View style={[styles.pillTag, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
                  <Text variant="caption" style={styles.bold}>
                    {side.badge}
                  </Text>
                </View>
                {p.selectable ? (
                  <View
                    style={[
                      styles.checkBox,
                      {
                        backgroundColor: picked ? c.green : "transparent",
                        borderColor: picked ? c.green : c.line2,
                      },
                    ]}
                  >
                    {picked ? <Icon name="check" size={14} color={c.greenInk} /> : null}
                  </View>
                ) : null}
              </View>
              <Text variant="subhead" style={styles.bold}>
                {side.title}
              </Text>
              {side.body ? (
                <Text variant="footnote" tone="muted">
                  {side.body}
                </Text>
              ) : null}
              {side.metrics.length > 0 ? (
                <View style={styles.metricGrid}>
                  {side.metrics.map((m) => (
                    <View key={m.label} style={[styles.metricBox, { backgroundColor: c.sunken, borderColor: c.line }]}>
                      <Text variant="caption" tone="faint">
                        {m.label}
                      </Text>
                      <Text variant="subhead" style={styles.bold}>
                        {m.text}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
          );
          if (!p.selectable || !p.name) {
            return (
              <View key={side.id} style={[styles.compareSide, { backgroundColor: c.raised, borderColor: c.line }]}>
                {content}
              </View>
            );
          }
          const fieldName = p.name;
          return (
            <Pressable
              key={side.id}
              accessibilityRole="radio"
              accessibilityState={{ selected: picked }}
              onPress={() => {
                haptics.selection();
                values.set({ [fieldName]: side.id });
              }}
              style={[
                styles.compareSide,
                {
                  backgroundColor: picked ? c.chosen : c.raised,
                  borderColor: picked ? c.greenGlow : c.line,
                },
              ]}
            >
              {content}
            </Pressable>
          );
        })}
      </View>
      {p.selectable && p.chooseSay ? (
        <Button
          variant={chose ? "secondary" : "primary"}
          size="sm"
          wide
          icon={chose ? "check" : undefined}
          label={chose ? t("blocks.said") : p.chooseLabel}
          disabled={chose || copy.busy}
          onPress={() => copy.say(chooseKey, p.chooseSay)}
        />
      ) : null}
    </View>
  );
}

/** Go-live readiness tracker cycling pending/done/blocked with 1-tap nudge or launch action. */
export function ChecklistPart({
  part: p,
  values,
  copy,
}: {
  part: Extract<BlockViewPart, { kind: "checklist" }>;
  values: MobileValues;
  copy: MobileSayContext;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const raw = values.state[p.stateKey];
  const current =
    typeof raw === "object" && raw !== null && !Array.isArray(raw) ? { ...(raw as Record<string, string>) } : {};
  const actKey = `${p.key}.${p.allReady ? "ready" : "nudge"}`;
  const acted = copy.said.has(actKey);

  const cycle = (id: string, status: ChecklistStatus) => {
    haptics.selection();
    const order: ChecklistStatus[] = ["pending", "done", "blocked"];
    const next = order[(order.indexOf(status) + 1) % order.length] ?? "done";
    values.set({ [p.stateKey]: { ...current, [id]: next } });
  };

  const labels: Record<ChecklistStatus, string> = {
    done: p.words.statusDone,
    pending: p.words.statusPending,
    blocked: p.words.statusBlocked,
  };

  return (
    <View style={[styles.card, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
      <View style={styles.rowBetween}>
        <View style={styles.flex}>{p.label ? <Eye text={p.label} /> : null}</View>
        <View
          style={[
            styles.pillTag,
            { backgroundColor: p.allReady ? c.chosen : c.raised, borderColor: p.allReady ? c.greenGlow : c.line2 },
          ]}
        >
          <Text variant="caption" style={[styles.bold, { color: p.allReady ? c.greenText : c.ink2 }]}>
            {p.words.readyBadge}
          </Text>
        </View>
      </View>

      <View style={[styles.track, { backgroundColor: c.plate }]}>
        <View style={[styles.trackFill, { width: `${p.pct}%`, backgroundColor: p.allReady ? c.green : c.ink }]} />
      </View>

      <View style={styles.listGap}>
        {p.items.map((item) => (
          <Pressable
            key={item.id}
            onPress={() => cycle(item.id, item.status)}
            style={[styles.rowCard, { backgroundColor: c.raised, borderColor: c.line }]}
          >
            <View
              style={[
                styles.chkDot,
                {
                  backgroundColor:
                    item.status === "done" ? c.green : item.status === "blocked" ? c.amber : "transparent",
                  borderColor: item.status === "pending" ? c.line2 : "transparent",
                },
              ]}
            >
              {item.status === "done" ? <Icon name="check" size={12} color={c.greenInk} /> : null}
              {item.status === "blocked" ? <Icon name="x" size={12} color={c.greenInk} /> : null}
            </View>
            <View style={styles.flex}>
              <Text variant="subhead" style={styles.semi}>
                {item.text}
              </Text>
              {item.owner || item.note ? (
                <Text variant="caption" tone="faint">
                  {[item.owner ? `@${item.owner}` : "", item.note].filter(Boolean).join(" · ")}
                </Text>
              ) : null}
            </View>
            <Text
              variant="caption"
              style={[
                styles.bold,
                { color: item.status === "done" ? c.greenText : item.status === "blocked" ? c.amberInk : c.muted },
              ]}
            >
              {labels[item.status]}
            </Text>
          </Pressable>
        ))}
      </View>

      <Button
        variant={acted ? "secondary" : p.allReady ? "primary" : "secondary"}
        size="sm"
        wide
        icon={acted ? "check" : undefined}
        label={acted ? t("blocks.said") : p.allReady ? p.readyLabel : p.nudgeLabel}
        disabled={acted || copy.busy}
        onPress={() => copy.say(actKey, p.allReady ? p.readySay : p.nudgeSay)}
      />
    </View>
  );
}

/** Saveable swipe-file and trend references with native external `https://` opening. */
export function ReferencesPart({
  part: p,
  values,
  copy,
}: {
  part: Extract<BlockViewPart, { kind: "references" }>;
  values: MobileValues;
  copy: MobileSayContext;
}) {
  const { t } = useTranslation();
  const c = useColors();
  const useKey = `${p.key}.use`;
  const used = copy.said.has(useKey);

  const toggleSave = (id: string) => {
    haptics.selection();
    const cur = p.items.filter((x) => x.saved).map((x) => x.id);
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    values.set({ [p.stateKey]: next });
  };

  return (
    <View style={[styles.card, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
      <View style={styles.rowBetween}>
        <View style={styles.flex}>{p.label ? <Eye text={p.label} /> : null}</View>
        <View style={[styles.pillTag, { backgroundColor: c.raised, borderColor: c.line2 }]}>
          <Text variant="caption" tone="muted">
            {p.words.savedCount}
          </Text>
        </View>
      </View>
      <View style={styles.listGap}>
        {p.items.map((item) => (
          <View
            key={item.id}
            style={[styles.refCard, { backgroundColor: c.raised, borderColor: item.saved ? c.greenGlow : c.line }]}
          >
            <View style={styles.rowBetween}>
              <View style={styles.rowWrap}>
                <View style={[styles.pillTag, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
                  <Text variant="caption" style={styles.semi}>
                    {item.source}
                  </Text>
                </View>
                {item.format ? (
                  <Text variant="caption" tone="faint">
                    {item.format}
                  </Text>
                ) : null}
              </View>
              <View style={styles.rowWrap}>
                {item.url ? (
                  <Button variant="ghost" size="sm" label={p.words.openLinkLabel} onPress={() => openLink(item.url)} />
                ) : null}
                <Button
                  variant={item.saved ? "primary" : "secondary"}
                  size="sm"
                  label={item.saved ? p.words.savedRef : p.words.saveRef}
                  onPress={() => toggleSave(item.id)}
                />
              </View>
            </View>
            <Text variant="subhead" style={styles.bold}>
              {item.title}
            </Text>
            {item.insight ? (
              <Text variant="caption" tone="muted">
                {item.insight}
              </Text>
            ) : null}
          </View>
        ))}
      </View>
      {p.savedCount > 0 ? (
        <Button
          variant={used ? "secondary" : "primary"}
          size="sm"
          wide
          icon={used ? "check" : undefined}
          label={used ? t("blocks.said") : p.useLabel}
          disabled={used || copy.busy}
          onPress={() => copy.say(useKey, p.useSay)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  eyebrow: { fontWeight: "600", letterSpacing: 0.6 },
  flex: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "700" },
  semi: { fontWeight: "600" },
  card: { gap: 10, padding: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  headCol: { gap: 8 },
  titleBlock: { gap: 2 },
  rowBetween: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  rowWrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  listGap: { gap: 8 },
  rowCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 10,
    paddingVertical: 9,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  rowTapMain: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 },
  meetRow: { gap: 8, padding: 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  dayCol: { minWidth: 30 },
  checkBox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  chkDot: {
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  chip: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  pillTag: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  feedGrid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  feedCell: {
    width: "31.5%",
    aspectRatio: 4 / 5,
    padding: 7,
    borderRadius: 10,
    borderWidth: 1,
    justifyContent: "space-between",
    overflow: "hidden",
  },
  feedBadge: { alignSelf: "flex-start", paddingHorizontal: 5, paddingVertical: 1, borderRadius: 999 },
  artStage: {
    width: "100%",
    borderRadius: 12,
    borderWidth: 1,
    overflow: "hidden",
    padding: 14,
    justifyContent: "flex-end",
  },
  artCopy: { gap: 4, zIndex: 1 },
  szBand: {
    position: "absolute",
    backgroundColor: "rgba(220,38,38,0.24)",
    paddingHorizontal: 6,
    paddingVertical: 4,
    borderColor: "rgba(248,113,113,0.85)",
  },
  szTop: { top: 0, left: 0, right: 0, height: "15%", borderBottomWidth: 1 },
  szRight: { top: "30%", right: 0, bottom: "22%", width: "20%", borderLeftWidth: 1, justifyContent: "center" },
  szBot: { bottom: 0, left: 0, right: 0, height: "22%", borderTopWidth: 1 },
  szText: { color: "#fecaca", fontWeight: "700", fontSize: 10 },
  pinBadge: {
    position: "absolute",
    width: 22,
    height: 22,
    marginLeft: -11,
    marginTop: -11,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
    zIndex: 3,
  },
  pinNoteRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  actionRow: { flexDirection: "row", gap: 8 },
  adAccount: { flexDirection: "row", alignItems: "center", gap: 6 },
  avaDot: { width: 18, height: 18, borderRadius: 9 },
  adStage: { gap: 4, padding: 12, borderRadius: 12, backgroundColor: "#151815" },
  adInk: { color: "#f4f6ef" },
  adBody: { color: "rgba(244,246,239,0.84)" },
  adMuted: { color: "rgba(244,246,239,0.68)" },
  metricGrid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  metricBox: { flexGrow: 1, flexBasis: "30%", padding: 8, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth },
  draftCard: {
    borderRadius: 18,
    borderWidth: 1,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  draftAccent: { position: "absolute", top: 0, left: 18, right: 18, height: 1.5, opacity: 0.65 },
  draftHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  draftIconBox: {
    width: 24,
    height: 24,
    borderRadius: 7,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
  draftMeta: {
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  draftMetaRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  draftMetaKey: { minWidth: 42 },
  draftSubject: { marginTop: 2 },
  draftToneRow: { paddingHorizontal: 14, paddingTop: 10 },
  draftBodyWrap: { paddingHorizontal: 14, paddingVertical: 12 },
  draftFoot: { paddingHorizontal: 14, paddingBottom: 14, gap: 8 },
  draftSecondaryRow: { flexDirection: "row", gap: 8 },
  draftSheetHead: { height: 44, alignItems: "center", justifyContent: "center", marginTop: -8, marginBottom: 8 },
  draftSheetClose: { position: "absolute", right: 0, top: 0, bottom: 0, justifyContent: "center" },
  draftSheetForm: { gap: 14 },
  draftSheetField: { gap: 6 },
  draftSheetActions: { flexDirection: "row", gap: 8, marginTop: 4 },
  input: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 },
  totalRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  compareSide: { padding: 12, borderRadius: 12, borderWidth: 1 },
  track: { height: 6, borderRadius: 3, overflow: "hidden" },
  trackFill: { height: "100%", borderRadius: 3 },
  refCard: { gap: 6, padding: 10, borderRadius: 12, borderWidth: 1 },
  voterRow: { flexDirection: "row", alignItems: "center" },
  voterBadge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  voterText: { fontSize: 9.5, fontWeight: "700" },
});
