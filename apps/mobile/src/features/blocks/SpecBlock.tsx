import {
  type BlockChange,
  useBlockAct,
  useBlockPipelineApprove,
  useBlockReply,
  useBlockValues,
  useMe,
} from "@talos/client";
import { blockOpenPhone } from "@talos/client/lib/block-open";
import type { ChartSpec } from "@talos/client/lib/chart";
import { clockHour } from "@talos/client/lib/format";
import type { AgentColorName } from "@talos/ui/agent/engine";
import {
  type BlockOpen,
  type BlockViewPart,
  type BlockWords,
  blockWidgetAt,
  classifyContentBlock,
  compileBlock,
  copyStudioWords,
  inputValue,
  instagramCaptionFold,
  isApprovalAction,
  type MarkedText,
  parseBlockSpec,
  pipelineWords,
  SCIENCE_PLOT,
  type ScienceSpec,
  type SlideEdit,
  SOLID_VIEWS,
  type SolidDimensions,
  type SolidSpec,
  type SolidView,
  sampleScience,
  scienceAxis,
  sciencePlot,
  sciencePlotRange,
  scienceTableText,
  solidDefaults,
  solidFace,
  solidVolume,
  viewBlock,
} from "@talos/ui/blocks/spec";
import * as Clipboard from "expo-clipboard";
import { randomUUID } from "expo-crypto";
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  findNodeHandle,
  type KeyDownEvent,
  type LayoutChangeEvent,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
  type ViewInstance,
} from "react-native";
import { GestureDetector, useExclusiveGestures, usePanGesture, useTapGesture } from "react-native-gesture-handler";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle, Path, Rect } from "react-native-svg";
import { scheduleOnRN } from "react-native-worklets";
import { botDoAgente, corDoBot } from "@/brand/bots";
import { openLink } from "@/lib/open-link";
import { serverUrl } from "@/lib/server";
import { useOrg } from "@/providers/org";
import {
  Button,
  fieldText,
  haptics,
  Icon,
  IconButton,
  Segmented,
  Text,
  ToggleSwitch,
  useReducedMotion,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { accentInk } from "@/ui/palette";
import { CARD_PAD } from "@/ui/rhythm";
import { useTheme } from "@/ui/theme";
import { ChartTable, ChartView } from "../chat/ChartCard";
import { keepSize, keptHeightAfter, keptSize, PAST_RULE } from "../chat/kept-sizes";
import { useLayoutKey } from "../chat/look";
import { Table } from "../chat/MessageSpans";
import { setPinDraft } from "../dashboards/logic";
import { liveRoute } from "../live-files/routes";
import { useColors, useDirectory, useOrgId } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { tapHaptic } from "../shared/parts";
import { BlockPipeline } from "./BlockPipeline";
import { INLINE_HEIGHT } from "./logic";
import { PieceViewer } from "./PieceViewer";
import { AgendaPart, SourcePart } from "./SectorParts";
import {
  AdPreviewPart,
  ArtReviewPart,
  ChangeNote,
  ChannelDraftPart,
  ChecklistPart,
  ComparePart,
  MeetingActionsPart,
  ReferencesPart,
  ScheduleGridPart,
  ScopeBuilderPart,
  VoterStack,
} from "./StudioParts";
import { sliderKeyAction, sliderValueForKey } from "./slider-keys";

/**
 * What the copy parts need from the block: the agent's bot color (its marks), a button's message to the agent
 * (`say`, sent at once), which buttons already sent theirs, and a note about one piece written on the whole screen
 * (`note`, true once it went).
 */
const Copy = createContext<{
  accent: string;
  accentInk: string;
  /**
   * `label`: the button's words, read with `text` to tell an approval of the work (`isApprovalAction`); `approves`
   * says it outright, for a studio part's own approval button (`approving`).
   */
  say: SayFn;
  said: ReadonlySet<string>;
  busy: boolean;
  agentName: string;
  note: (text: string) => Promise<boolean>;
  /** A button's server action (`act`) and a place it opens (docs/adr/doug-0020-doug-sector-cards.md). */
  act: (name: string) => void;
  acting: boolean;
  open: (to: BlockOpen) => void;
}>({
  accent: "#e2b02d",
  accentInk: "#92400e",
  say: () => {},
  said: new Set(),
  busy: false,
  agentName: "",
  note: async () => false,
  act: () => {},
  acting: false,
  open: () => {},
});

/** A button's message to the agent; `approves` marks an approval of the work without reading its words. */
type SayFn = (key: string, text: string, label?: string, approves?: boolean) => void;

/**
 * A studio part's own approval button (`key`): its message goes as any, and it moves the block on to its next step,
 * the same parts and buttons as on the web (`approving` in apps/web's SpecBlock).
 */
function approving<T extends { say: SayFn }>(copy: T, key: string, label: string): T {
  return {
    ...copy,
    say: (k: string, text: string) => copy.say(k, text, k === key ? label : undefined, k === key ? true : undefined),
  };
}

/** Live caption text from the block's first `copy` part so feed previews follow hook switches and edits. */
const CopyCaption = createContext<string>("");
const BlockPin = createContext<{
  preview: (path: string) => ReturnType<typeof blockWidgetAt>;
  open: (path: string) => void;
} | null>(null);

function PinPart({ path }: { path: string }) {
  const pin = useContext(BlockPin);
  const { t } = useTranslation();
  if (!pin?.preview(path)) return null;
  return <Button variant="ghost" size="sm" icon="pin" label={t("widgets.pin.action")} onPress={() => pin.open(path)} />;
}

/** Current viewer identity for collaborative block voting and change attribution. */
const CurrentUser = createContext<{ id: string; name: string } | null>(null);

/** A "#rrggbb" with an opacity, as "#rrggbbaa". */
const alpha = (hex: string, a: number) =>
  /^#[0-9a-f]{6}$/i.test(hex)
    ? `${hex}${Math.round(a * 255)
        .toString(16)
        .padStart(2, "0")}`
    : hex;

type Sent = { text: string; at: string };
/** What this person sent from a block and whether they opened it whole, kept while the app runs. */
const kept = new Map<string, { sent?: Sent; open?: boolean; said?: Set<string> }>();
const keptOf = (key: string) => {
  let k = kept.get(key);
  if (!k) {
    k = {};
    kept.set(key, k);
  }
  return k;
};

type Values = ReturnType<typeof useBlockValues> & { oldVersion: boolean };

/**
 * A live block drawn by the app itself (ADR 0113): the parts the agent described, with the app's own controls, over
 * the state everyone in the conversation shares. Nothing the agent wrote runs on the phone: its words reach the screen
 * only as text, and its formulas are read by our interpreter (`@talos/ui/blocks/spec`). So it needs no web view,
 * draws at once with the message, and any number of them can be on screen.
 */
export function SpecBlock({
  id,
  version,
  currentVersion,
  spec: raw,
  agentId,
  title,
  screen = false,
}: {
  id: string;
  version: number;
  currentVersion: number;
  spec: Record<string, unknown>;
  agentId: string;
  /** The block's title, which tells a reel's script from a carousel's copy as the server reads it. */
  title?: string;
  screen?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { colors: c, scheme } = useTheme();
  const orgId = useOrgId();
  const me = useMe().data;
  const dir = useDirectory();
  const toast = useToast();
  const agent = dir.agentById.get(agentId);
  const look = agentLook(agent);
  const accent = look.color;
  const botColor = corDoBot(
    botDoAgente({
      name: agent?.name ?? "",
      handle: agent?.handle,
      role: agent?.role,
      id: agent?.id ?? look.color,
      look: look.shape ? { shape: look.shape, color: look.color, eyes: look.eyes, accessory: look.accessory } : null,
    }),
  );
  const blockKey = `${id}@${version}`;
  const compiled = useMemo(() => {
    try {
      return compileBlock(parseBlockSpec(raw));
    } catch {
      return null;
    }
  }, [raw]);
  const values = { ...useBlockValues(orgId, id, version), oldVersion: version !== currentVersion };
  const reply = useBlockReply(orgId, id);
  const acting = useBlockAct(orgId, id);
  const thousand = t("mobile.blocks.thousand");
  const words = useMemo<BlockWords>(() => ({ locale: i18n.language, thousand }), [i18n.language, thousand]);
  const view = useMemo(
    () => (compiled ? viewBlock(compiled, values.state, words) : null),
    [compiled, values.state, words],
  );
  const firstCopy = useMemo(() => (view ? (findCopyPart(view.parts)?.text ?? "") : ""), [view]);
  const [sent, setSent] = useState<Sent | null>(keptOf(blockKey).sent ?? null);
  const [open, setOpen] = useState(keptOf(blockKey).open ?? false);
  // How tall its parts are whole, kept across the list's unmounts (`kept-sizes.ts`): a block coming back is cut from
  // its first frame. Never measured yet, it shows no taller than the card, a point past it (`PAST_RULE`): a tall one
  // drew whole for a frame and then shrank, moving every row under it as the person scrolled. Its own for each version,
  // width and text size: the height of the one before is not this one's (a shorter one stayed cut over blank space).
  const sizeKey = `spec:${blockKey}:${useLayoutKey()}`;
  const [sized, setSized] = useState(() => ({ key: sizeKey, height: keptSize(sizeKey) ?? 0 }));
  if (sized.key !== sizeKey) setSized({ key: sizeKey, height: keptSize(sizeKey) ?? 0 });
  const height = sized.height;
  const [said, setSaid] = useState<ReadonlySet<string>>(() => new Set(keptOf(blockKey).said));
  // A content block's next step (docs/adr/doug-0152-jev-content-pipeline.md): what it holds, and its approval.
  const content = useMemo(() => {
    try {
      return classifyContentBlock(parseBlockSpec(raw), title);
    } catch {
      return null;
    }
  }, [raw, title]);
  const approve = useBlockPipelineApprove(orgId, id);
  const [asked, setAsked] = useState(0);
  // A press on its way (the approval first, then the message): a second press in between does nothing.
  const saying = useRef(false);

  if (!compiled || !view) {
    return (
      <View style={styles.broken}>
        <Text variant="subhead" style={styles.bold}>
          {t("blocks.brokenTitle")}
        </Text>
        <Text variant="footnote" tone="muted">
          {t("blocks.brokenBody")}
        </Text>
      </View>
    );
  }

  const previewPin = (path: string) => {
    if (version !== currentVersion || view.errors.length || !values.loaded || values.saving || !agent) return null;
    const preview = blockWidgetAt(view.parts, path);
    return preview && { ...preview, title: preview.title || title || t("widgets.pin.label") };
  };
  const openPin = (partPath: string) => {
    const preview = previewPin(partPath);
    if (!preview) return;
    setPinDraft({
      agentId,
      source: {
        artifactId: id,
        version,
        partPath,
        rev: values.rev,
        mode: "snapshot",
        locale: i18n.language.startsWith("pt") ? "pt-BR" : "en",
        clientRequestId: randomUUID(),
      },
      preview,
    });
    router.push("/widget-pin");
  };
  const tall = !screen && height > INLINE_HEIGHT;
  // Cut at the card's height, or under the cap before the first measure: a text there reads no taller than its room,
  // so a measure taken then only ever raises the height kept (`keptHeightAfter`). Kept as measured, a block with one
  // long text read short cut, showed whole, read tall and was cut again, on every layout. Opened, it has no cap at all.
  const capped = !screen && !open && (tall || height === 0);
  const openWhole = () => {
    tapHaptic();
    keptOf(blockKey).open = true;
    setOpen(true);
  };
  const send = () => {
    const draft = view.send;
    if (!draft?.ready || reply.isPending) return;
    tapHaptic();
    const text = draft.text;
    reply.mutate(
      { text, clientId: randomUUID() },
      {
        onSuccess: () => {
          const done = { text, at: new Date().toISOString() };
          keptOf(blockKey).sent = done;
          setSent(done);
        },
        onError: () => toast({ title: t("mobile.blocks.sendFailed"), icon: "x" }),
      },
    );
  };
  const same = sent !== null && sent.text === view.send?.text;
  const say: SayFn = async (key, text, label, approves) => {
    if (reply.isPending || saying.current) return;
    tapHaptic();
    // A button that approves content's work also approves it on the server, first: everyone sees it approved, the
    // card with its next step opens under the block, and the agent's run that the message starts already reads that
    // the card has the next step (it never hands the work on a second time). The message goes either way.
    if (content?.applicable && (approves ?? isApprovalAction(label ?? "", text))) {
      saying.current = true;
      try {
        await approveWork(key, text, label ?? null);
      } finally {
        saying.current = false;
      }
    }
    reply.mutate(
      { text, clientId: randomUUID() },
      {
        onSuccess: () => {
          const next = new Set(said).add(key);
          keptOf(blockKey).said = next;
          setSaid(next);
          haptics.success();
        },
        onError: () => toast({ title: t("mobile.blocks.sendFailed"), icon: "x" }),
      },
    );
  };
  // Settles either way: a failed approval is said in a toast, and the message to the agent still goes.
  const approveWork = async (key: string, text: string, label: string | null) => {
    if (approve.isPending) return;
    setAsked((n) => n + 1);
    try {
      await approve.mutateAsync({ version, clientRequestId: randomUUID(), label, say: text, buttonKey: key });
    } catch {
      toast({ title: pipelineWords(i18n.language).failed, icon: "x" });
    }
  };
  const note = (text: string) =>
    new Promise<boolean>((done) => {
      reply.mutate(
        { text, clientId: randomUUID() },
        {
          onSuccess: () => done(true),
          onError: () => {
            toast({ title: t("mobile.blocks.sendFailed"), icon: "x" });
            done(false);
          },
        },
      );
    });
  const act = (name: string) => {
    if (acting.isPending) return;
    tapHaptic();
    acting.mutate(name, {
      onSuccess: () => haptics.success(),
      onError: () => toast({ title: t("mobile.blocks.actFailed"), icon: "x" }),
    });
  };
  const openPlace = (to: BlockOpen) => {
    tapHaptic();
    const target = blockOpenPhone(to);
    if (target?.kind === "outside") openLink(target.href);
    else if (target?.kind === "app") {
      const query = target.search ? `?${new URLSearchParams(target.search).toString()}` : "";
      router.push(`${target.path}${query}` as never);
    }
  };
  const time = sent
    ? new Intl.DateTimeFormat(i18n.language, { hour: clockHour(i18n.language), minute: "2-digit" }).format(
        new Date(sent.at),
      )
    : "";

  return (
    <View>
      <View style={capped ? (tall ? styles.cut : styles.unmeasured) : undefined}>
        <View
          style={styles.body}
          onLayout={(e: LayoutChangeEvent) => {
            // Under the cut a clamped text fills its room, so a reading below the cut is the parts' whole height.
            const next = keptHeightAfter(height, Math.ceil(e.nativeEvent.layout.height), capped, INLINE_HEIGHT);
            if (next === null) return;
            keepSize(sizeKey, next);
            setSized((now) => (now.key === sizeKey ? { key: sizeKey, height: next } : now));
          }}
        >
          <Copy.Provider
            value={{
              accent: botColor,
              accentInk: accentInk(botColor, scheme),
              say,
              said,
              busy: reply.isPending,
              agentName: agent?.name ?? "",
              note,
              act,
              acting: acting.isPending,
              open: openPlace,
            }}
          >
            <CurrentUser.Provider value={me?.user ? { id: me.user.id, name: me.user.name } : null}>
              <CopyCaption.Provider value={firstCopy}>
                <BlockPin.Provider value={{ preview: previewPin, open: openPin }}>
                  <Parts parts={view.parts} values={values} accent={accent} />
                </BlockPin.Provider>
              </CopyCaption.Provider>
            </CurrentUser.Provider>
          </Copy.Provider>
        </View>
        {tall && !open ? (
          <LinearGradient pointerEvents="none" colors={[`${c.raised}00`, c.raised]} style={styles.fade} />
        ) : null}
      </View>
      {tall && !open ? (
        <View style={styles.more}>
          <Button variant="ghost" size="sm" icon="down" label={t("channel.long.more")} onPress={openWhole} />
        </View>
      ) : null}
      {view.send ? (
        same ? (
          <View style={[styles.foot, { borderTopColor: c.line2 }]}>
            <View style={styles.sent}>
              <View style={[styles.mark, { backgroundColor: c.ok }]} />
              <Text variant="footnote" tone="muted">
                {t("mobile.blocks.sentAt", { time })}
              </Text>
            </View>
          </View>
        ) : (
          <View style={[styles.foot, { borderTopColor: c.line2 }]}>
            <Text variant="footnote" tone="muted">
              {view.send.ready
                ? `${t("mobile.blocks.goesTo", { name: agent?.name ?? "" })} ${view.send.text}`
                : view.send.hint}
            </Text>
            <Button
              variant="primary"
              wide
              label={view.send.label}
              disabled={!view.send.ready}
              loading={reply.isPending}
              onPress={send}
            />
          </View>
        )
      ) : null}
      <BlockPipeline
        id={id}
        version={version}
        content={content}
        state={values.state}
        rev={values.rev}
        asked={asked}
        approving={approve.isPending}
        open={openPlace}
      />
    </View>
  );
}

function Parts({ parts, values, accent }: { parts: BlockViewPart[]; values: Values; accent: AgentColorName }) {
  return (
    <>
      {parts.map((p) => (
        <Part key={p.key} part={p} values={values} accent={accent} />
      ))}
    </>
  );
}

function DiagramPart({ part, values }: { part: Extract<BlockViewPart, { kind: "diagram" }>; values: Values }) {
  const { org } = useOrg();
  const { i18n } = useTranslation();
  const pt = i18n.language.startsWith("pt");
  const toast = useToast();
  const working = useRef(false);
  const [busy, setBusy] = useState(false);
  const canOpen =
    !values.oldVersion &&
    (Boolean(part.canvasId) ||
      (values.loaded && org?.permissions?.includes("post") && org.permissions.includes("upload_files")));
  const open = async () => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    try {
      const id = part.canvasId ?? (await values.diagram(part.diagram.name));
      if (id) router.push(liveRoute("canvas", id));
    } catch {
      toast({ title: pt ? "Não foi possível abrir o canvas" : "Could not open canvas", tone: "danger" });
    } finally {
      working.current = false;
      setBusy(false);
    }
  };
  return (
    <View style={styles.list}>
      <Text variant="callout" accessibilityRole="header">
        {part.diagram.label}
      </Text>
      <Text variant="subhead" tone="ink2">
        {part.diagram.description}
      </Text>
      {values.oldVersion && (
        <Text variant="subhead" tone="ink2">
          {pt ? "Versão anterior · somente leitura" : "Older version · read-only"}
        </Text>
      )}
      {part.reading.nodes.map(({ id, text }) => (
        <Text key={id} variant="subhead" tone="ink2">
          {text}
        </Text>
      ))}
      {part.reading.edges.map(({ id, text }) => (
        <Text key={id} variant="subhead" tone="ink2">
          {text}
        </Text>
      ))}
      {canOpen && (
        <Button
          variant="secondary"
          disabled={busy}
          onPress={() => void open()}
          label={pt ? "Abrir no canvas" : "Open in canvas"}
        />
      )}
    </View>
  );
}

function Part({ part: p, values, accent }: { part: BlockViewPart; values: Values; accent: AgentColorName }) {
  const c = useColors();
  const copy = useContext(Copy);
  const { t } = useTranslation();
  const set = (raw: unknown) => {
    const name = "name" in p ? p.name : undefined;
    if (typeof name !== "string") return;
    const v = inputValue(p, raw);
    if (v !== undefined) values.set({ [name]: v });
  };
  switch (p.kind) {
    case "diagram":
      return <DiagramPart part={p} values={values} />;
    case "heading":
      return (
        <Text variant="callout" style={styles.heading}>
          {p.text}
        </Text>
      );
    case "text":
      return (
        <Text variant="subhead" tone="ink2">
          {p.text}
        </Text>
      );
    case "note":
      if (p.solid) return <SolidNote key={JSON.stringify(p.solid)} solid={p.solid} />;
      return p.science ? (
        <ScienceNote key={JSON.stringify(p.science)} science={p.science} />
      ) : (
        <Text variant="footnote" tone="faint">
          {p.text}
        </Text>
      );
    case "list":
      return (
        <View style={styles.list}>
          {p.items.map((item, i) => (
            // Lines of one list have no id but their place.
            // biome-ignore lint/suspicious/noArrayIndexKey: see above
            <View key={i} style={styles.listRow}>
              <Text variant="subhead" tone="faint">
                •
              </Text>
              <Text variant="subhead" tone="ink2" style={styles.flex}>
                {item}
              </Text>
            </View>
          ))}
        </View>
      );
    case "slider":
      return (
        <View>
          <Label text={p.label} value={p.shown} />
          <Slider part={p} onChange={set} />
        </View>
      );
    case "choice":
      return (
        <View>
          {p.label ? <Label text={p.label} /> : null}
          <Segmented items={p.options.map((o) => ({ key: o, label: o }))} value={p.value ?? ""} onChange={set} />
        </View>
      );
    case "field":
      return <Field part={p} onChange={set} />;
    case "switch":
      return (
        <Pressable
          onPress={() => {
            haptics.selection();
            set(!p.value);
          }}
          accessibilityRole="switch"
          accessibilityLabel={p.label}
          accessibilityState={{ checked: p.value }}
          style={styles.switch}
        >
          <Text variant="subhead" tone="ink2" style={[styles.flex, styles.semi]}>
            {p.label}
          </Text>
          <ToggleSwitch value={p.value} />
        </Pressable>
      );
    case "stats":
      return (
        <View style={styles.stats}>
          {p.items.map((s) => (
            <View key={s.key} style={[styles.stat, { backgroundColor: c.sunken, borderColor: c.line }]}>
              <Text variant="footnote" tone="muted">
                {s.label}
              </Text>
              <Text variant="title2" numberOfLines={1} adjustsFontSizeToFit style={styles.number}>
                {s.text}
              </Text>
              {s.sub ? (
                <Text variant="caption" tone={s.tone === "up" ? "ok" : s.tone === "down" ? "danger" : "faint"}>
                  {s.sub}
                </Text>
              ) : null}
              <PinPart path={s.key} />
            </View>
          ))}
        </View>
      );
    case "result":
      return (
        <>
          <Result label={p.label} text={p.text} change={p.name ? values.changes[p.name] : undefined} />
          <PinPart path={p.key} />
        </>
      );
    case "progress":
      return (
        <View>
          <Label text={p.label} value={p.text} />
          <View style={[styles.track, { backgroundColor: c.plate }]}>
            <View style={[styles.fill, { width: `${p.share * 100}%`, backgroundColor: c.ink }]} />
          </View>
        </View>
      );
    case "chart":
      return <BlockChart part={p} accent={accent} />;
    case "table":
      return (
        <Table
          header={p.columns.map((text) => [{ kind: "text", text }])}
          rows={p.rows.map((row) => row.map((text) => [{ kind: "text", text }]))}
          align={p.columns.map(() => "left")}
          surface={c.raised}
        />
      );
    case "more":
      return <More label={p.label} parts={p.parts} values={values} accent={accent} />;
    case "row":
      if (p.parts.length >= 2 && p.parts.every((child) => child.kind === "card")) {
        return <RowCarousel parts={p.parts} values={values} accent={accent} />;
      }
      return (
        <View style={styles.row}>
          {p.parts.map((child) => (
            <View key={child.key} style={styles.rowItem}>
              <Part part={child} values={values} accent={accent} />
            </View>
          ))}
        </View>
      );
    case "card": {
      const inner = (
        <>
          {p.label || p.sub ? (
            <View style={styles.cardHead}>
              {p.label ? (
                <Text variant="subhead" style={styles.bold}>
                  {p.label}
                </Text>
              ) : null}
              {p.sub ? (
                <Text variant="footnote" tone="faint">
                  {p.sub}
                </Text>
              ) : null}
            </View>
          ) : null}
          <Parts parts={p.parts} values={values} accent={accent} />
        </>
      );
      const look = [
        styles.card,
        { backgroundColor: c.raised, borderColor: p.selected ? c.ink : c.line2 },
        p.selected ? styles.cardOn : null,
      ];
      if (!p.pick) return <View style={look}>{inner}</View>;
      const pick = p.pick;
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: p.selected }}
          onPress={() => {
            haptics.selection();
            values.set({ [pick.name]: pick.value });
          }}
          style={({ pressed }) => [look, pressed ? styles.pressed : null]}
        >
          {inner}
        </Pressable>
      );
    }
    case "actions":
      // A card's buttons with a main one of its own (`primary`): side by side as they fit, the main one first; alone,
      // it takes the card's width (docs/adr/doug-0020-doug-sector-cards.md).
      if (p.chosen) {
        const only = p.buttons.length === 1;
        return (
          <View style={styles.actions}>
            {p.buttons.map((b) => {
              const done = b.done || copy.said.has(b.key);
              return (
                <Button
                  key={b.key}
                  variant={b.lead && !done ? "primary" : "secondary"}
                  size="sm"
                  wide={only}
                  label={b.done ? t("mobile.blocks.done") : done ? t("blocks.said") : b.label}
                  icon={done ? "check" : undefined}
                  disabled={done || (b.say !== null && copy.busy) || (b.act !== null && copy.acting)}
                  onPress={() => {
                    if (b.set) values.set(b.set);
                    if (b.draw) void values.draw(b.draw.name, b.draw.options);
                    if (b.say) copy.say(b.key, b.say, b.label);
                    if (b.act) copy.act(b.act);
                    if (b.open) copy.open(b.open);
                  }}
                />
              );
            })}
          </View>
        );
      }
      // Buttons that speak for the person ("Pedir ajuste", "Aprovar"): the last is the main answer, full width.
      if (p.buttons.some((b) => b.say !== null)) {
        const rest = p.buttons.slice(0, -1);
        const main = p.buttons[p.buttons.length - 1];
        const button = (b: (typeof p.buttons)[number], lead: boolean) => {
          const done = copy.said.has(b.key);
          return (
            <Button
              key={b.key}
              variant={lead ? "primary" : "secondary"}
              wide
              label={done ? t("blocks.said") : b.label}
              icon={done ? "check" : undefined}
              disabled={done || (b.say !== null && copy.busy)}
              onPress={() => {
                if (b.set) values.set(b.set);
                if (b.draw) void values.draw(b.draw.name, b.draw.options);
                if (b.say) copy.say(b.key, b.say, b.label);
                else tapHaptic();
              }}
            />
          );
        };
        return (
          <View style={styles.sayActions}>
            {rest.length ? (
              <View style={styles.sayRow}>
                {rest.map((b) => (
                  <View key={b.key} style={styles.sayCell}>
                    {button(b, false)}
                  </View>
                ))}
              </View>
            ) : null}
            {main ? button(main, true) : null}
          </View>
        );
      }
      return (
        <View
          style={[
            styles.actions,
            { justifyContent: p.align === "center" ? "center" : p.align === "start" ? "flex-start" : "flex-end" },
          ]}
        >
          {p.buttons.map((b) => (
            <Button
              key={b.key}
              variant={b.lead ? "primary" : "secondary"}
              size="sm"
              label={b.label}
              onPress={() => {
                if (b.set) values.set(b.set);
                if (b.draw) void values.draw(b.draw.name, b.draw.options);
                if (b.act) copy.act(b.act);
                if (b.open) copy.open(b.open);
                else if (!b.act) tapHaptic();
              }}
            />
          ))}
        </View>
      );
    case "tags":
      return (
        <View style={styles.tags}>
          {p.items.map((tag, i) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: tags have no id but their place
              key={i}
              style={[
                styles.tag,
                i === 0
                  ? { backgroundColor: alpha(copy.accent, 0.24), borderColor: alpha(copy.accent, 0.7) }
                  : { backgroundColor: c.sunken, borderColor: c.line2 },
              ]}
            >
              <Text variant="caption" tone={i === 0 ? "ink" : "ink2"} style={i === 0 ? styles.bold : styles.semi}>
                {tag}
              </Text>
            </View>
          ))}
        </View>
      );
    case "hook":
      return (
        <View>
          {p.label ? <Eyebrow text={p.label} /> : null}
          <Text variant="title" style={styles.hook}>
            <Marked text={p.text} color={copy.accentInk} />
          </Text>
        </View>
      );
    case "hooks":
      return <HookPicker part={p} values={values} />;
    case "ideas":
      return <IdeasDeck part={p} values={values} />;
    case "slides":
      return <Slides part={p} values={values} />;
    case "poster":
      return <Poster part={p} />;
    case "fields":
      return (
        <View style={styles.fields}>
          {p.items.map((f, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one list, in order
            <View key={i}>
              <Text variant="footnote" tone="muted">
                {f.label}
              </Text>
              <Text variant="subhead">{f.value}</Text>
            </View>
          ))}
        </View>
      );
    case "copy":
      return <CopyText part={p} values={values} />;
    case "source":
      return <SourcePart service={p.service} title={p.title} count={p.count} />;
    case "agenda":
      return <AgendaPart part={p} onOpen={copy.open} />;
    case "timeline":
      return <Timeline part={p} values={values} />;
    case "schedule_grid":
      return <ScheduleGridPart part={p} values={values} copy={approving(copy, `${p.key}.commit`, p.commitLabel)} />;
    case "art_review":
      return <ArtReviewPart part={p} values={values} copy={approving(copy, `${p.key}.approve`, p.approveLabel)} />;
    case "ad_preview":
      return <AdPreviewPart part={p} />;
    case "channel_draft":
      return <ChannelDraftPart part={p} values={values} copy={approving(copy, `${p.key}.send`, p.approveLabel)} />;
    case "meeting_actions":
      return <MeetingActionsPart part={p} values={values} copy={copy} />;
    case "scope_builder":
      return <ScopeBuilderPart part={p} values={values} />;
    case "compare":
      return <ComparePart part={p} values={values} copy={copy} />;
    case "checklist":
      return <ChecklistPart part={p} values={values} copy={copy} />;
    case "references":
      return <ReferencesPart part={p} values={values} copy={copy} />;
    case "video_templates":
      return <VideoTemplates part={p} />;
  }
}

function findCopyPart(list: BlockViewPart[]): Extract<BlockViewPart, { kind: "copy" }> | null {
  for (const p of list) {
    if (p.kind === "copy") return p;
    if ("parts" in p) {
      const found = findCopyPart(p.parts);
      if (found) return found;
    }
  }
  return null;
}

function Eyebrow({ text }: { text: string }) {
  return (
    <Text variant="caption" tone="muted" style={styles.eyebrow}>
      {text.toUpperCase()}
    </Text>
  );
}

/** A text with its marked words on a band of the agent's color. */
function Marked({ text, color }: { text: MarkedText; color: string }) {
  return (
    <>
      {text.before}
      {text.mark ? <Text style={{ backgroundColor: alpha(color, 0.42) }}>{text.mark}</Text> : null}
      {text.after}
    </>
  );
}

const SLIDE = 132;
/** The viewer draws a piece at the screen's width and the type grows with it, up to what a 4:5 card still holds. */
const BIG_FROM = 240;

/** One slide of a carousel at a given width: its number and tag, its title, its text and optional art note. */
function SlideFace({
  item: x,
  index: i,
  width,
  editedLabel,
  artPrefix,
}: {
  item: Extract<BlockViewPart, { kind: "slides" }>["items"][number];
  index: number;
  width: number;
  editedLabel?: string;
  artPrefix?: string;
}) {
  const c = useColors();
  const copy = useContext(Copy);
  const big = width >= BIG_FROM;
  return (
    <View
      style={[
        styles.slide,
        // Large, the card grows with its words from 4:5 down: the viewer is where they are read, never cut off.
        big ? [styles.slideBig, { aspectRatio: undefined, minHeight: Math.round(width * 1.25) }] : null,
        {
          width,
          backgroundColor: c.sunken,
          borderColor: x.edited ? c.greenText : x.tag ? alpha(copy.accent, 0.7) : c.line2,
        },
      ]}
    >
      {x.tag && i === 0 ? (
        <LinearGradient
          pointerEvents="none"
          colors={[alpha(copy.accent, 0.32), alpha(copy.accent, 0)]}
          start={{ x: 0.1, y: 0 }}
          end={{ x: 0.6, y: 0.8 }}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
      <View style={styles.slideHead}>
        <Text variant={big ? "footnote" : "caption"} tone="faint" style={styles.bold}>
          {String(i + 1).padStart(2, "0")}
          {x.tag ? ` · ${x.tag.toUpperCase()}` : ""}
        </Text>
        {x.edited && editedLabel ? (
          <View style={[styles.slideEditedPill, { backgroundColor: c.chosen }]}>
            <Text variant="caption" style={[styles.bold, { color: c.greenText }]}>
              {editedLabel}
            </Text>
          </View>
        ) : null}
      </View>
      <Text variant={big ? "title2" : "footnote"} style={[big ? styles.posterTitle : styles.bold, styles.slideTitle]}>
        {x.title}
      </Text>
      {x.text ? (
        <Text variant={big ? "body" : "caption"} tone={big ? "ink2" : "muted"}>
          {x.text}
        </Text>
      ) : null}
      {x.art ? (
        <View style={[styles.slideArtBox, { borderTopColor: c.line }]}>
          <Text variant={big ? "footnote" : "caption"} style={{ color: copy.accentInk }}>
            {artPrefix ? `${artPrefix}: ${x.art}` : x.art}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** A static post as it will look, at a given width (the conversation caps it, the viewer fills the screen). */
function PosterFace({ part: p, width }: { part: Extract<BlockViewPart, { kind: "poster" }>; width?: number }) {
  const c = useColors();
  const copy = useContext(Copy);
  const big = width !== undefined && width >= BIG_FROM;
  return (
    <View
      style={[
        styles.poster,
        width !== undefined ? { width, maxWidth: width } : null,
        big && width !== undefined
          ? [styles.posterBig, { aspectRatio: undefined, minHeight: Math.round(width * 1.25) }]
          : null,
        { backgroundColor: c.sunken, borderColor: alpha(copy.accent, 0.6) },
      ]}
      accessible
      accessibilityLabel={[p.eyebrow, `${p.title.before}${p.title.mark}${p.title.after}`, p.sub, p.button]
        .filter(Boolean)
        .join(". ")}
    >
      <LinearGradient
        pointerEvents="none"
        colors={[alpha(copy.accent, 0.38), alpha(copy.accent, 0)]}
        start={{ x: 1, y: 0 }}
        end={{ x: 0.2, y: 0.75 }}
        style={StyleSheet.absoluteFill}
      />
      {p.eyebrow ? (
        <Text variant={big ? "footnote" : "caption"} tone="ink2" style={styles.posterEyebrow}>
          {p.eyebrow}
        </Text>
      ) : null}
      <Text variant={big ? "display2" : "title2"} style={styles.posterTitle}>
        {p.title.before}
        {p.title.mark ? <Text style={{ color: copy.accentInk }}>{p.title.mark}</Text> : null}
        {p.title.after}
      </Text>
      {p.sub ? (
        <Text variant={big ? "body" : "footnote"} tone="ink2">
          {p.sub}
        </Text>
      ) : null}
      {p.button ? (
        <View style={[styles.posterButton, { backgroundColor: copy.accent }]}>
          <Text variant={big ? "subhead" : "footnote"} style={[styles.bold, { color: "#0b0b0b" }]}>
            {p.button}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** A tap opens the piece on the whole screen: what a thumbnail can't show, and where a note about it is written. */
function Opens({ label, onPress, children }: { label: string; onPress: () => void; children: ReactNode }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => {
        tapHaptic();
        onPress();
      }}
      style={({ pressed }) => (pressed ? styles.pressed : null)}
    >
      {children}
    </Pressable>
  );
}

/** A static post in the conversation: tapped, it opens on the whole screen. */
function Poster({ part }: { part: Extract<BlockViewPart, { kind: "poster" }> }) {
  const { t } = useTranslation();
  const copy = useContext(Copy);
  const [open, setOpen] = useState(false);
  const title = `${part.title.before}${part.title.mark}${part.title.after}`.trim();
  return (
    <View style={styles.posterWrap}>
      <Opens label={t("mobile.blocks.openPiece")} onPress={() => setOpen(true)}>
        <PosterFace part={part} />
      </Opens>
      {part.art ? (
        <Text variant="caption" style={{ color: copy.accentInk }}>
          {part.artPrefix}: {part.art}
        </Text>
      ) : null}
      <PieceViewer
        visible={open}
        title={part.eyebrow || t("mobile.blocks.posterTitle")}
        pages={[
          { about: t("mobile.blocks.aboutPoster", { title }), face: (w) => <PosterFace part={part} width={w} /> },
        ]}
        start={0}
        agentName={copy.agentName}
        onClose={() => setOpen(false)}
        onNote={copy.note}
      />
    </View>
  );
}

/** A reel's script beat by beat with Storyboard, Teleprompter, and scene-by-scene cut review. */
function Timeline({ part: p, values }: { part: Extract<BlockViewPart, { kind: "timeline" }>; values: Values }) {
  const { t } = useTranslation();
  const c = useColors();
  const copy = useContext(Copy);
  const { fonts } = useTheme();
  const [open, setOpen] = useState<number | null>(null);
  const [mode, setMode] = useState<"storyboard" | "teleprompter">("storyboard");
  const [copied, setCopied] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [burned, setBurned] = useState(true);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  useEffect(() => {
    if (!playing || p.items.length < 2) return;
    const timer = setInterval(() => {
      setActiveIdx((i) => (i + 1) % p.items.length);
    }, 1400);
    return () => clearInterval(timer);
  }, [playing, p.items.length]);
  const safeIdx = Math.min(activeIdx, Math.max(0, p.items.length - 1));
  const activeBeat = p.items[safeIdx];
  const progressPct = p.items.length > 0 ? Math.round(((safeIdx + 1) / p.items.length) * 100) : 100;
  const toggleFlag = (idx: number) => {
    haptics.selection();
    const raw = values.state[p.stateKey];
    const obj = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    const prev =
      typeof obj.flagged === "object" && obj.flagged !== null && !Array.isArray(obj.flagged)
        ? { ...(obj.flagged as Record<string, string>) }
        : {};
    if (prev[String(idx)]) delete prev[String(idx)];
    else prev[String(idx)] = "1";
    values.set({ [p.stateKey]: { ...obj, flagged: prev } });
  };
  const beat = (x: (typeof p.items)[number], big: boolean) => (
    <>
      <View style={styles.beatTop}>
        <Text
          variant={big ? "subhead" : "caption"}
          style={[styles.time, styles.bold, { color: copy.accentInk, fontFamily: fonts.mono }]}
        >
          {x.time}
        </Text>
        {x.stage ? (
          <View style={[styles.stagePill, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
            <Text variant="caption" tone="ink2" style={styles.bold}>
              {x.stage.toUpperCase()}
            </Text>
          </View>
        ) : null}
      </View>
      <Text variant={big ? "title" : "subhead"}>{x.text}</Text>
      {x.note ? (
        <Text variant={big ? "body" : "footnote"} tone="muted">
          {x.note}
        </Text>
      ) : null}
      {x.screen ? (
        <View style={[styles.screen, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
          <Text variant={big ? "subhead" : "caption"} tone="ink2" style={styles.bold}>
            {x.screen}
          </Text>
        </View>
      ) : null}
    </>
  );
  return (
    <View style={styles.tlWrap}>
      {p.label || p.pace || p.teleprompter || p.reviewable ? (
        <View style={styles.tlHead}>
          <View style={styles.tlTitleRow}>
            {p.label ? <Eyebrow text={p.label} /> : null}
            {p.pace ? (
              <View style={[styles.pacePill, { backgroundColor: c.chosen, borderColor: c.greenGlow }]}>
                <Text variant="caption" style={[styles.bold, { color: c.greenText }]}>
                  {p.pace}
                </Text>
              </View>
            ) : null}
          </View>
          <View style={styles.tlControls}>
            {p.reviewable ? (
              <Button
                variant="ghost"
                size="sm"
                label={burned ? p.words.burnedCaptionsOn : p.words.burnedCaptionsOff}
                onPress={() => setBurned((b) => !b)}
              />
            ) : null}
            {p.teleprompter ? (
              <Segmented
                items={[
                  { key: "storyboard", label: p.words.storyboardMode },
                  { key: "teleprompter", label: p.words.teleprompterMode },
                ]}
                value={mode}
                onChange={(k) => setMode(k as "storyboard" | "teleprompter")}
                wide="fit"
              />
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              label={copied ? t("blocks.copied") : p.words.copyScript}
              onPress={() => {
                void Clipboard.setStringAsync(p.spokenScript).then(() => {
                  haptics.success();
                  setCopied(true);
                });
              }}
            />
          </View>
        </View>
      ) : null}
      {p.reviewable && activeBeat ? (
        <View style={[styles.cutStage, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
          <View style={styles.tlTitleRow}>
            <View style={[styles.stagePill, { backgroundColor: c.raised, borderColor: c.line2 }]}>
              <Text variant="caption" style={styles.bold}>
                {activeBeat.time}
                {activeBeat.stage ? ` · ${activeBeat.stage}` : ""}
              </Text>
            </View>
            {activeBeat.note ? (
              <Text variant="caption" tone="faint" numberOfLines={1} style={styles.flex}>
                {activeBeat.note}
              </Text>
            ) : null}
          </View>
          <Text variant="subhead" style={styles.bold}>
            {activeBeat.text}
          </Text>
          {burned && activeBeat.screen ? (
            <View style={[styles.cutBurned, { backgroundColor: "#141514" }]}>
              <Text variant="caption" style={[styles.bold, { color: "#fafaf7" }]}>
                {activeBeat.screen}
              </Text>
            </View>
          ) : null}
          <View style={[styles.cutTrack, { backgroundColor: c.plate }]}>
            <View style={[styles.cutFill, { width: `${progressPct}%`, backgroundColor: c.green }]} />
          </View>
          <View style={styles.tlControls}>
            <Button
              variant="secondary"
              size="sm"
              label={playing ? p.words.cutPause : p.words.cutPlay}
              onPress={() => setPlaying((v) => !v)}
            />
            <Text variant="caption" tone="faint">
              {safeIdx + 1}/{p.items.length} · {p.durationSec}s
            </Text>
          </View>
        </View>
      ) : null}
      {p.style ? (
        <Text variant="footnote" tone="muted">
          {p.style}
        </Text>
      ) : null}
      {mode === "storyboard" || !p.teleprompter ? (
        <View style={[styles.timeline, { borderLeftColor: c.line2 }]}>
          {p.items.map((x, i) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: the beats of one script, in order
              key={i}
              style={[
                styles.tlBeatWrap,
                x.flagged ? { backgroundColor: alpha(c.amber, 0.14), borderRadius: 10 } : null,
              ]}
            >
              <View style={styles.flex}>
                <Opens
                  label={t("mobile.blocks.openPiece")}
                  onPress={() => (p.reviewable ? setActiveIdx(i) : setOpen(i))}
                >
                  <View
                    style={[
                      styles.beat,
                      i > 0 ? { borderTopColor: c.line, borderTopWidth: StyleSheet.hairlineWidth } : null,
                    ]}
                  >
                    <View
                      style={[
                        styles.dot,
                        { backgroundColor: (p.reviewable ? i === safeIdx : i === 0) ? copy.accent : c.faint },
                      ]}
                    />
                    {beat(x, false)}
                  </View>
                </Opens>
              </View>
              {p.reviewable ? (
                <View style={styles.tlFlagBtn}>
                  <Button
                    variant={x.flagged ? "primary" : "ghost"}
                    size="sm"
                    label={x.flagged ? p.words.sceneFlag : p.words.sceneOk}
                    onPress={() => toggleFlag(i)}
                  />
                </View>
              ) : null}
            </View>
          ))}
        </View>
      ) : (
        <View style={[styles.prompterBox, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
          {p.items.map((x, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: paragraphs of the spoken script, in order
            <Text key={i} variant="title" style={styles.prompterLine}>
              {x.text}
            </Text>
          ))}
        </View>
      )}
      <PieceViewer
        visible={open !== null}
        title={p.label || t("mobile.blocks.reelTitle")}
        pages={p.items.map((x) => ({
          about: t("mobile.blocks.aboutBeat", { time: x.time }),
          face: (w) => (
            <View style={[styles.beatBig, { width: w, backgroundColor: c.raised, borderColor: c.line2 }]}>
              {beat(x, true)}
            </View>
          ),
        }))}
        start={open ?? 0}
        agentName={copy.agentName}
        onClose={() => setOpen(null)}
        onNote={copy.note}
      />
    </View>
  );
}

/** Horizontal snap carousel when a row holds 2+ cards so cards stay readable on phones. */
function RowCarousel({ parts, values, accent }: { parts: BlockViewPart[]; values: Values; accent: AgentColorName }) {
  const c = useColors();
  const copy = useContext(Copy);
  const { width: winW } = useWindowDimensions();
  const [at, setAt] = useState(0);
  const cardW = Math.max(220, Math.min(284, Math.round(winW - 92)));
  const step = cardW + 10;

  return (
    <View style={styles.rowCarouselWrap}>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        snapToInterval={step}
        snapToAlignment="start"
        decelerationRate="fast"
        style={styles.rowCarouselScroll}
        contentContainerStyle={styles.rowCarousel}
        scrollEventThrottle={32}
        onScroll={(e) => {
          const next = Math.round(e.nativeEvent.contentOffset.x / step);
          setAt(Math.max(0, Math.min(parts.length - 1, next)));
        }}
      >
        {parts.map((child) => (
          <View key={child.key} style={{ width: cardW }}>
            <Part part={child} values={values} accent={accent} />
          </View>
        ))}
      </ScrollView>
      {parts.length > 2 ? (
        <View style={styles.dots}>
          {parts.map((child, i) => (
            <View key={child.key} style={[styles.dotSmall, { backgroundColor: i === at ? copy.accent : c.line2 }]} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** A carousel's slides in Studio rail (editable in full-screen viewer) or Instagram Feed preview. */
function Slides({ part, values }: { part: Extract<BlockViewPart, { kind: "slides" }>; values: Values }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const copy = useContext(Copy);
  const caption = useContext(CopyCaption);
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const [mode, setMode] = useState<"studio" | "feed">("studio");
  const [feedAt, setFeedAt] = useState(0);
  const [expanded, setExpanded] = useState(false);

  const safeFeedAt = Math.min(feedAt, Math.max(0, part.items.length - 1));
  const feedSlide = part.items[safeFeedAt];
  const studio = useMemo(() => copyStudioWords(i18n.language), [i18n.language]);
  const captionFold = useMemo(() => (caption ? instagramCaptionFold(caption) : null), [caption]);

  const updateSlide = (index: number, patch: Partial<SlideEdit>) => {
    const base = part.items[index];
    if (!base) return;
    const rawCurrent = values.state[part.stateKey];
    const nextMap: Record<string, SlideEdit> =
      typeof rawCurrent === "object" && rawCurrent !== null && !Array.isArray(rawCurrent)
        ? { ...(rawCurrent as Record<string, SlideEdit>) }
        : {};
    const prev = nextMap[String(index)] ?? {};
    const nextTitle = patch.title !== undefined ? patch.title : (prev.title ?? base.title);
    const nextText = patch.text !== undefined ? patch.text : (prev.text ?? base.text);
    const nextArt = patch.art !== undefined ? patch.art : (prev.art ?? base.art);
    const entry: SlideEdit = {};
    if (nextTitle !== base.baseTitle) entry.title = nextTitle;
    if (nextText !== base.baseText) entry.text = nextText;
    if (nextArt !== base.baseArt) entry.art = nextArt;
    if (Object.keys(entry).length === 0) delete nextMap[String(index)];
    else nextMap[String(index)] = entry;
    values.set({ [part.stateKey]: nextMap });
  };

  const resetSlide = (index: number) => {
    const rawCurrent = values.state[part.stateKey];
    const nextMap: Record<string, SlideEdit> =
      typeof rawCurrent === "object" && rawCurrent !== null && !Array.isArray(rawCurrent)
        ? { ...(rawCurrent as Record<string, SlideEdit>) }
        : {};
    delete nextMap[String(index)];
    values.set({ [part.stateKey]: nextMap });
  };

  return (
    <View style={styles.slidesWrap}>
      {part.label || part.preview === "instagram" ? (
        <View style={styles.slidesHead}>
          {part.label ? <Eyebrow text={part.label} /> : null}
          {part.preview === "instagram" ? (
            <Segmented
              items={[
                { key: "studio", label: part.words.studioMode },
                { key: "feed", label: part.words.feedMode },
              ]}
              value={mode}
              onChange={(k) => setMode(k as "studio" | "feed")}
              wide
            />
          ) : null}
        </View>
      ) : null}
      {mode === "studio" ? (
        <>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            snapToInterval={SLIDE + 8}
            decelerationRate="fast"
            style={styles.slidesScroll}
            contentContainerStyle={styles.slides}
            scrollEventThrottle={32}
            onScroll={(e) => setAt(Math.round(e.nativeEvent.contentOffset.x / (SLIDE + 8)))}
          >
            {part.items.map((x, i) => (
              <Opens
                // biome-ignore lint/suspicious/noArrayIndexKey: the slides of one carousel, in order
                key={i}
                label={t("mobile.blocks.openSlide", { at: i + 1 })}
                onPress={() => setOpen(i)}
              >
                <SlideFace
                  item={x}
                  index={i}
                  width={SLIDE}
                  editedLabel={part.words.edited}
                  artPrefix={part.words.artPrefix}
                />
              </Opens>
            ))}
          </ScrollView>
          {part.items.length > 2 ? (
            <View style={styles.dots}>
              {part.items.map((_, i) => (
                <View
                  // biome-ignore lint/suspicious/noArrayIndexKey: one dot per slide
                  key={i}
                  style={[styles.dotSmall, { backgroundColor: i === at ? copy.accent : c.line2 }]}
                />
              ))}
            </View>
          ) : null}
        </>
      ) : feedSlide ? (
        <View style={[styles.igCard, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
          <View style={styles.igHead}>
            <View style={[styles.igAva, { backgroundColor: copy.accent }]} />
            <Text variant="footnote" style={[styles.flex, styles.bold]}>
              {part.account || "@marca"}
            </Text>
            <Text variant="caption" tone="faint" style={styles.number}>
              {safeFeedAt + 1}/{part.items.length}
            </Text>
          </View>
          <View style={[styles.igStage, { backgroundColor: c.raised, borderColor: c.line2 }]}>
            {feedSlide.tag ? (
              <View style={[styles.igTag, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
                <Text variant="caption" tone="ink2" style={styles.bold}>
                  {feedSlide.tag.toUpperCase()}
                </Text>
              </View>
            ) : null}
            <Text variant="title2" style={styles.posterTitle}>
              {feedSlide.title}
            </Text>
            {feedSlide.text ? (
              <Text variant="subhead" tone="ink2">
                {feedSlide.text}
              </Text>
            ) : null}
          </View>
          {part.items.length > 1 ? (
            <View style={styles.igNav}>
              <IconButton
                icon="left"
                label={t("live.slides.present.previous")}
                small
                disabled={safeFeedAt === 0}
                onPress={() => {
                  haptics.selection();
                  setFeedAt((n) => Math.max(0, n - 1));
                }}
              />
              <View style={styles.igDots}>
                {part.items.map((_, i) => (
                  <View
                    // biome-ignore lint/suspicious/noArrayIndexKey: dots track slide position
                    key={i}
                    style={[
                      styles.igDot,
                      { backgroundColor: i === safeFeedAt ? c.greenText : c.line2, width: i === safeFeedAt ? 14 : 6 },
                    ]}
                  />
                ))}
              </View>
              <IconButton
                icon="right"
                label={t("live.slides.present.nextSlide")}
                small
                disabled={safeFeedAt >= part.items.length - 1}
                onPress={() => {
                  haptics.selection();
                  setFeedAt((n) => Math.min(part.items.length - 1, n + 1));
                }}
              />
            </View>
          ) : null}
          {captionFold && caption ? (
            <View style={styles.igCap}>
              <Text variant="footnote" tone="ink2">
                <Text variant="footnote" style={styles.bold}>
                  {part.account ? part.account.replace(/^@/, "") : "marca"}{" "}
                </Text>
                {expanded || !captionFold.truncated ? caption : `${captionFold.preview} `}
                {captionFold.truncated && !expanded ? (
                  <Text
                    variant="footnote"
                    tone="faint"
                    style={styles.bold}
                    onPress={() => {
                      tapHaptic();
                      setExpanded(true);
                    }}
                  >
                    {part.words.moreFold}
                  </Text>
                ) : null}
              </Text>
              <Text variant="caption" style={{ color: captionFold.fitsHook ? c.greenText : c.amberInk }}>
                {captionFold.fitsHook ? studio.hookFitsFold : studio.hookOverFold(captionFold.firstLineLen)}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
      <PieceViewer
        visible={open !== null}
        title={part.label || t("mobile.blocks.carouselTitle")}
        pages={part.items.map((x, i) => ({
          about: t("mobile.blocks.aboutSlide", { at: i + 1, title: x.title }),
          face: (w) => (
            <SlideFace item={x} index={i} width={w} editedLabel={part.words.edited} artPrefix={part.words.artPrefix} />
          ),
          ...(part.editable
            ? {
                edit: {
                  fields: { title: x.title, text: x.text, art: x.art },
                  edited: x.edited,
                  labels: {
                    edit: part.words.edit,
                    done: part.words.doneEditing,
                    reset: part.words.reset,
                    title: part.words.slideTitleLabel,
                    text: part.words.slideTextLabel,
                    art: part.words.slideArtLabel,
                  },
                  onChange: (patch) => updateSlide(i, patch),
                  onReset: () => resetSlide(i),
                },
              }
            : {}),
        }))}
        start={open ?? 0}
        agentName={copy.agentName}
        onClose={() => setOpen(null)}
        onNote={copy.note}
      />
    </View>
  );
}

/** Multi-selectable post ideation deck with format filters and batch team handoffs. */
function IdeasDeck({ part: p, values }: { part: Extract<BlockViewPart, { kind: "ideas" }>; values: Values }) {
  const { t } = useTranslation();
  const c = useColors();
  const copy = useContext(Copy);
  const viewer = useContext(CurrentUser);
  const [filter, setFilter] = useState("all");
  const activeFilter = filter !== "all" && p.filters.includes(filter) ? filter : "all";
  const shown = activeFilter === "all" ? p.items : p.items.filter((x) => x.group === activeFilter);
  const toggle = (id: string) => {
    haptics.selection();
    const next = p.selectedIds.includes(id) ? p.selectedIds.filter((x) => x !== id) : [...p.selectedIds, id];
    const patch: Record<string, unknown> = { [p.stateKey]: next };
    if (p.collaborative && viewer) {
      patch[p.voteKey] = { ...p.voteMap, [viewer.id]: { name: viewer.name, pick: next } };
    }
    values.set(patch);
  };
  const devKey = `${p.key}.develop`;
  const schedKey = `${p.key}.schedule`;
  const devSaid = copy.said.has(devKey);
  const schedSaid = copy.said.has(schedKey);
  return (
    <View style={styles.ideasWrap}>
      {p.label || p.note ? (
        <View style={styles.ideasHead}>
          {p.label ? <Eyebrow text={p.label} /> : null}
          {p.note ? (
            <Text variant="footnote" tone="faint">
              {p.note}
            </Text>
          ) : null}
        </View>
      ) : null}
      {p.filters.length > 0 ? (
        <View style={styles.filterRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: activeFilter === "all" }}
            onPress={() => {
              haptics.selection();
              setFilter("all");
            }}
            style={[
              styles.filterPill,
              {
                backgroundColor: activeFilter === "all" ? c.chosen : c.sunken,
                borderColor: activeFilter === "all" ? c.greenGlow : c.line2,
              },
            ]}
          >
            <Text variant="caption" style={[styles.bold, { color: activeFilter === "all" ? c.ink : c.muted }]}>
              {p.words.all} ({p.items.length})
            </Text>
          </Pressable>
          {p.filters.map((group) => {
            const on = activeFilter === group;
            return (
              <Pressable
                key={group}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => {
                  haptics.selection();
                  setFilter(group);
                }}
                style={[
                  styles.filterPill,
                  {
                    backgroundColor: on ? c.chosen : c.sunken,
                    borderColor: on ? c.greenGlow : c.line2,
                  },
                ]}
              >
                <Text variant="caption" style={[styles.bold, { color: on ? c.ink : c.muted }]}>
                  {group}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
      <View style={styles.ideasList}>
        {shown.map((item) => (
          <Pressable
            key={item.id}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: item.selected }}
            onPress={() => toggle(item.id)}
            style={({ pressed }) => [
              styles.ideaCard,
              {
                backgroundColor: item.selected ? c.chosen : c.sunken,
                borderColor: item.selected ? c.greenGlow : c.line2,
              },
              pressed ? styles.pressed : null,
            ]}
          >
            <View style={styles.ideaTop}>
              <View style={styles.ideaBadges}>
                <View
                  style={[
                    styles.tag,
                    { backgroundColor: alpha(copy.accent, 0.22), borderColor: alpha(copy.accent, 0.65) },
                  ]}
                >
                  <Text variant="caption" style={styles.bold}>
                    {item.format}
                  </Text>
                </View>
                {item.funnel ? (
                  <View style={[styles.tag, { backgroundColor: c.raised, borderColor: c.line2 }]}>
                    <Text variant="caption" tone="muted" style={styles.semi}>
                      {item.funnel}
                    </Text>
                  </View>
                ) : null}
              </View>
              {p.collaborative ? <VoterStack voters={item.voters} accent={copy.accent} /> : null}
              <View
                style={[
                  styles.checkBox,
                  item.selected
                    ? { backgroundColor: c.green, borderColor: c.green }
                    : { backgroundColor: c.raised, borderColor: c.line2 },
                ]}
              >
                {item.selected ? <Icon name="check" size={14} color={c.greenInk} /> : null}
              </View>
            </View>
            <Text variant="subhead" style={styles.bold}>
              {item.title}
            </Text>
            {item.thesis ? (
              <Text variant="footnote" tone="muted">
                <Text variant="footnote" tone="ink2" style={styles.semi}>
                  {p.words.thesisLabel}:{" "}
                </Text>
                {item.thesis}
              </Text>
            ) : null}
            {item.signal || item.owner ? (
              <View style={[styles.ideaFoot, { borderTopColor: c.line }]}>
                <Text variant="caption" tone="faint" style={styles.flex}>
                  {item.signal}
                </Text>
                {item.owner ? (
                  <Text variant="caption" tone="ink2" style={styles.bold}>
                    → {item.owner}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </Pressable>
        ))}
      </View>
      {p.showActions ? (
        <View style={styles.ideasActions}>
          <Button
            variant={devSaid ? "secondary" : "primary"}
            wide
            label={devSaid ? t("blocks.said") : p.developLabel}
            disabled={devSaid || copy.busy || p.selectedCount === 0}
            onPress={() => copy.say(devKey, p.developSay, p.developLabel, true)}
          />
          {p.scheduleLabel ? (
            <Button
              variant="secondary"
              wide
              label={schedSaid ? t("blocks.said") : p.scheduleLabel}
              disabled={schedSaid || copy.busy || p.selectedCount === 0}
              onPress={() => copy.say(schedKey, p.scheduleSay, p.scheduleLabel ?? undefined, true)}
            />
          ) : null}
          <Text variant="caption" tone="faint" style={styles.ideasCount}>
            {p.words.selectedCount}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** Reactive A/B/C hook switcher updating cover, script, caption, team votes and handoff simultaneously. */
function HookPicker({ part: p, values }: { part: Extract<BlockViewPart, { kind: "hooks" }>; values: Values }) {
  const c = useColors();
  const copy = useContext(Copy);
  const viewer = useContext(CurrentUser);
  const activeItem = p.items.find((x) => x.selected) ?? p.items[0];
  const pickHook = (text: string) => {
    haptics.selection();
    const patch: Record<string, unknown> = { [p.name]: text };
    if (p.collaborative && viewer) {
      patch[p.voteKey] = { ...p.voteMap, [viewer.id]: { name: viewer.name, pick: text } };
    }
    values.set(patch);
  };
  return (
    <View style={styles.hooksWrap}>
      <View style={styles.hooksHead}>
        <View style={styles.flex}>{p.label ? <Eyebrow text={p.label} /> : null}</View>
        <View style={styles.hookRightMeta}>
          {p.collaborative && p.majorityLabel ? (
            <View style={[styles.pacePill, { backgroundColor: c.raised, borderColor: c.line2 }]}>
              <Text variant="caption" style={styles.bold}>
                {p.majorityLabel}
              </Text>
            </View>
          ) : null}
          <ChangeNote change={values.changes[p.name]} />
          <View style={[styles.pacePill, { backgroundColor: c.chosen, borderColor: c.greenGlow }]}>
            <Text variant="caption" style={[styles.bold, { color: c.greenText }]}>
              {p.words.anglesCount}
            </Text>
          </View>
        </View>
      </View>
      <View style={styles.hookPills}>
        {p.items.map((item) => (
          <Pressable
            key={item.letter}
            accessibilityRole="radio"
            accessibilityState={{ selected: item.selected }}
            onPress={() => pickHook(item.text)}
            style={[
              styles.hookPill,
              {
                backgroundColor: item.selected ? c.chosen : c.sunken,
                borderColor: item.selected ? c.greenGlow : c.line2,
              },
            ]}
          >
            <View style={styles.hookPillInner}>
              <Text variant="caption" style={[styles.bold, { color: item.selected ? c.greenText : c.ink2 }]}>
                {item.letter} · {item.angle}
                {item.recommended ? " ★" : ""}
              </Text>
              {p.collaborative && item.voters.length > 0 ? (
                <VoterStack voters={item.voters} accent={copy.accent} />
              ) : null}
            </View>
          </Pressable>
        ))}
      </View>
      {activeItem ? (
        <View style={[styles.hookPreview, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
          <Text variant="subhead" style={styles.bold}>
            {activeItem.text}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

/** Editing styles side by side, each with its moving preview: tapping one sends the person's pick to the agent. */
function VideoTemplates({ part: p }: { part: Extract<BlockViewPart, { kind: "video_templates" }> }) {
  const { t } = useTranslation();
  const c = useColors();
  const copy = useContext(Copy);
  const base = serverUrl().replace(/\/+$/, "");
  const referenceKey = `${p.key}.reference`;
  const referenceSaid = copy.said.has(referenceKey);
  return (
    <View style={styles.vtWrap}>
      {p.label ? <Eyebrow text={p.label} /> : null}
      {p.prompt ? (
        <Text variant="subhead" tone="muted">
          {p.prompt}
        </Text>
      ) : null}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.slidesScroll}
        contentContainerStyle={styles.slides}
      >
        {p.items.map((item) => {
          const key = `${p.key}.${item.id}`;
          const said = copy.said.has(key);
          const uri = item.previewUrl.startsWith("http") ? item.previewUrl : `${base}${item.previewUrl}`;
          return (
            <View
              key={item.id}
              style={[
                styles.vtCard,
                {
                  backgroundColor: c.sunken,
                  borderColor: item.recommended ? alpha(copy.accent, 0.7) : c.line2,
                },
              ]}
            >
              <View style={styles.vtMedia}>
                <Image
                  source={{ uri }}
                  style={StyleSheet.absoluteFill}
                  contentFit="cover"
                  accessibilityLabel={item.name}
                />
                <View style={styles.vtBadges}>
                  <View style={styles.vtAspectBadge}>
                    <Text variant="caption" style={[styles.bold, { color: "#ffffff" }]}>
                      {item.aspect}
                    </Text>
                  </View>
                  {item.recommended ? (
                    <View style={[styles.vtBadge, { backgroundColor: copy.accent }]}>
                      <Text variant="caption" style={[styles.bold, { color: "#0b0b0b" }]}>
                        {p.words.recommended}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </View>
              <View style={styles.vtBody}>
                <Text variant="subhead" style={styles.bold}>
                  {item.name}
                </Text>
                {item.summary ? (
                  <Text variant="caption" tone="muted" numberOfLines={3}>
                    {item.summary}
                  </Text>
                ) : null}
                {item.tags.length > 0 ? (
                  <View style={styles.tags}>
                    {item.tags.map((tag) => (
                      <View key={tag} style={[styles.tag, { backgroundColor: c.raised, borderColor: c.line2 }]}>
                        <Text variant="caption" tone="ink2" style={styles.semi}>
                          {tag}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : null}
                <View style={styles.vtFoot}>
                  <Button
                    variant={item.recommended && !said ? "primary" : "secondary"}
                    size="sm"
                    wide
                    label={said ? t("blocks.said") : p.words.use}
                    icon={said ? "check" : undefined}
                    disabled={said || copy.busy}
                    onPress={() => copy.say(key, item.say)}
                  />
                </View>
              </View>
            </View>
          );
        })}
      </ScrollView>
      {p.allowReference ? (
        <View style={styles.vtRef}>
          <Button
            variant="ghost"
            size="sm"
            label={referenceSaid ? t("blocks.said") : p.words.reference}
            icon={referenceSaid ? "check" : undefined}
            disabled={referenceSaid || copy.busy}
            onPress={() => copy.say(referenceKey, p.words.referenceSay)}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Text to paste as is (a caption), with optional inline editing, fold indicator and Copy button. */
function CopyText({ part, values }: { part: Extract<BlockViewPart, { kind: "copy" }>; values: Values }) {
  const { t } = useTranslation();
  const c = useColors();
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <View style={styles.copyWrap}>
      <View style={styles.copyHead}>
        <View style={styles.copyTitleRow}>
          {part.label ? <Eyebrow text={part.label} /> : null}
          {part.edited ? (
            <View style={[styles.slideEditedPill, { backgroundColor: c.chosen }]}>
              <Text variant="caption" style={[styles.bold, { color: c.greenText }]}>
                {part.words.edited}
              </Text>
            </View>
          ) : null}
        </View>
        <View style={styles.copyActs}>
          {part.editable && part.edited ? (
            <Button
              variant="ghost"
              size="sm"
              label={part.words.reset}
              onPress={() => {
                tapHaptic();
                values.set({ [part.stateKey]: null });
              }}
            />
          ) : null}
          {part.editable ? (
            <Button
              variant="ghost"
              size="sm"
              label={editing ? part.words.doneEditing : part.words.edit}
              onPress={() => {
                tapHaptic();
                setEditing((v) => !v);
              }}
            />
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            icon={copied ? "check" : "copy"}
            label={copied ? t("blocks.copied") : t("blocks.copy")}
            onPress={() => {
              void Clipboard.setStringAsync(part.text).then(() => {
                haptics.success();
                setCopied(true);
              });
            }}
          />
        </View>
      </View>
      {editing && part.editable ? (
        <TextInput
          value={part.text}
          onChangeText={(next) => values.set({ [part.stateKey]: next })}
          multiline
          maxLength={2200}
          accessibilityLabel={part.label || part.words.edit}
          style={[
            styles.field,
            styles.fieldBig,
            fieldText("body"),
            { color: c.ink, backgroundColor: c.raised, borderColor: c.line2 },
          ]}
        />
      ) : (
        <View style={[styles.copyBox, { backgroundColor: c.sunken, borderColor: c.line2 }]}>
          <Text variant="subhead" tone="ink2" selectable>
            {part.text}
          </Text>
        </View>
      )}
      {part.fold ? (
        <Text variant="caption" style={{ color: part.fold.fitsHook ? c.greenText : c.amberInk }}>
          {part.fold.hint}
        </Text>
      ) : null}
    </View>
  );
}

function Label({ text, value }: { text: string; value?: string }) {
  return (
    <View style={styles.label}>
      <Text variant="footnote" tone="muted" style={[styles.flex, styles.semi]}>
        {text}
      </Text>
      {value !== undefined ? (
        <Text variant="footnote" style={[styles.bold, styles.number]}>
          {value}
        </Text>
      ) : null}
    </View>
  );
}

const THUMB = 22;

/**
 * The kit's slider on the phone: a track that fills with ink and a cut-corner thumb, dragged sideways (a vertical
 * drag stays the conversation's scroll) or tapped. It snaps to the part's step and says each new value as it lands.
 */
function ScienceNote({ science }: { science: ScienceSpec }) {
  const { i18n } = useTranslation();
  const c = useColors();
  const pt = i18n.language?.startsWith("pt");
  const [values, setValues] = useState<Record<string, number>>({});
  const [step, setStep] = useState(0);
  const last = science.steps.length - 1;
  const points = useMemo(() => sampleScience(science, values), [science, values]);
  const axis = sciencePlotRange(points);
  const { width, height } = SCIENCE_PLOT;
  const xLabel = scienceAxis(science.domain.label, science.domain.unit);
  const yLabel = scienceAxis(science.output.label, science.output.unit);
  const num = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: science.output.precision });
  const xNum = new Intl.NumberFormat(i18n.language, { maximumSignificantDigits: 17 });
  const missing = pt ? "Indefinido" : "Undefined";
  const tableRows = points.map(({ x, y }): [string, string] => [xNum.format(x), y === null ? missing : num.format(y)]);
  return (
    <View style={scienceStyles.body}>
      <Text variant="subhead">{science.summary}</Text>
      <Text variant="footnote" tone="faint">
        {yLabel} = {science.formula}
      </Text>
      {science.parameters.map((p) => {
        const value = values[p.name] ?? p.value;
        const shown = scienceAxis(xNum.format(value), p.unit);
        return (
          <View key={p.name}>
            <Label text={p.label} value={shown} />
            <Slider
              part={{ ...p, kind: "slider", key: p.name, value, shown }}
              onChange={(next) => setValues((old) => ({ ...old, [p.name]: next }))}
            />
          </View>
        );
      })}
      {axis && (
        <Text variant="footnote" tone="faint">
          {pt
            ? `Escala de ${yLabel}: ${xNum.format(axis.low)} a ${xNum.format(axis.high)}`
            : `${yLabel} scale: ${xNum.format(axis.low)} to ${xNum.format(axis.high)}`}
        </Text>
      )}
      <Svg accessible={false} width="100%" height={height} viewBox={`0 0 ${width} ${height}`}>
        <Path d={`M8 8V${height - 8}H${width - 8}`} fill="none" stroke={c.line2} />
        {sciencePlot(science, points).map(({ x, cx, cy }) => (
          <Circle key={x} cx={cx} cy={cy} r={3} fill={c.ink} />
        ))}
      </Svg>
      <Table
        header={[xLabel, yLabel].map((text) => [{ kind: "text", text }])}
        rows={tableRows.map((row) => row.map((text) => [{ kind: "text" as const, text }]))}
        align={["left", "left"]}
        surface={c.raised}
        accessibilityLabel={scienceTableText(xLabel, yLabel, tableRows)}
      />
      {points.some(({ y }) => y === null) && (
        <Text variant="footnote" tone="faint">
          {pt ? "Pontos sem valor finito não aparecem no gráfico." : "Points without a finite value are not plotted."}
        </Text>
      )}
      <Text variant="subhead" accessibilityLiveRegion="polite">
        {step + 1}/{last + 1} · {science.steps[step]}
      </Text>
      {last > 0 && (
        <View style={scienceStyles.actions}>
          <Button
            variant="ghost"
            size="sm"
            disabled={step === 0}
            label={pt ? "Voltar" : "Previous"}
            onPress={() => setStep(step - 1)}
          />
          <Button
            variant="ghost"
            size="sm"
            disabled={step === last}
            label={pt ? "Avançar" : "Next"}
            onPress={() => setStep(step + 1)}
          />
        </View>
      )}
    </View>
  );
}

function SolidNote({ solid }: { solid: SolidSpec }) {
  const { i18n } = useTranslation();
  const c = useColors();
  const pt = i18n.language?.startsWith("pt");
  const [dimensions, setDimensions] = useState(() => solidDefaults(solid));
  const [face, setFace] = useState<SolidView>("front");
  const names = pt ? { front: "Frente", top: "Topo", side: "Lado" } : { front: "Front", top: "Top", side: "Side" };
  const num = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 6 });
  const sizes = solidFace(dimensions, face);
  const scale = 100 / Math.max(...sizes);
  const w = sizes[0] * scale;
  const h = sizes[1] * scale;
  return (
    <View style={scienceStyles.body}>
      <Text variant="subhead">{solid.description}</Text>
      {solid.dimensions.map((p, i) => {
        const value = dimensions[i] ?? p.value;
        const shown = `${num.format(value)} cm`;
        return (
          <View key={p.name}>
            <Label text={p.label} value={shown} />
            <Slider
              part={{ ...p, kind: "slider", key: p.name, value, shown }}
              onChange={(next) =>
                setDimensions((old) => {
                  const result: SolidDimensions = [...old];
                  result[i] = next;
                  return result;
                })
              }
            />
          </View>
        );
      })}
      <Text variant="subhead">
        {dimensions.map((n) => num.format(n)).join(" × ")} cm · Volume: {num.format(solidVolume(dimensions))} cm³
      </Text>
      <View style={scienceStyles.actions}>
        {SOLID_VIEWS.map((side) => (
          <Button
            key={side}
            variant={face === side ? "secondary" : "ghost"}
            size="sm"
            onPress={() => setFace(side)}
            label={solid.points.find((point) => point.face === side)?.label ?? names[side]}
          />
        ))}
      </View>
      <Text variant="footnote" tone="faint">
        {names[face]}: {sizes.map((n) => num.format(n)).join(" × ")} cm
      </Text>
      <Svg accessible={false} width="100%" height={120} viewBox="0 0 240 120">
        <Rect x={(240 - w) / 2} y={(120 - h) / 2} width={w} height={h} fill="none" stroke={c.ink} />
      </Svg>
    </View>
  );
}

const scienceStyles = StyleSheet.create({
  body: { gap: 12 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
});

function Slider({
  part,
  onChange,
}: {
  part: Extract<BlockViewPart, { kind: "slider" }>;
  onChange: (value: number) => void;
}) {
  const c = useColors();
  const root = useRef<ViewInstance | null>(null);
  const [focusId, setFocusId] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const { min, max, step, value } = part;
  const share = (value - min) / (max - min);
  const x = useSharedValue(share);
  const track = useSharedValue(0);
  const dragging = useSharedValue(false);
  useEffect(() => {
    if (!dragging.value) x.value = share;
  }, [share, x, dragging]);
  useEffect(() => {
    setFocusId(root.current ? (findNodeHandle(root.current) ?? null) : null);
  }, []);
  const last = useRef(value);
  const shareNow = useRef(share);
  shareNow.current = share;
  // Let go between two steps: the thumb lands on the step the value took.
  const settle = () => {
    x.value = withTiming(shareNow.current, { duration: 120 });
  };
  const land = (to: number) => {
    const exact = min + Math.round((to * (max - min)) / step) * step;
    const next = Number(Math.min(max, Math.max(min, exact)).toFixed(10));
    if (next === last.current) return;
    last.current = next;
    haptics.selection();
    onChange(next);
  };
  const follow = (px: number) => {
    "worklet";
    const w = track.value;
    if (w <= 0) return;
    const to = Math.min(1, Math.max(0, (px - THUMB / 2) / Math.max(1, w - THUMB)));
    x.value = to;
    scheduleOnRN(land, to);
  };
  const pan = usePanGesture({
    // Sideways only: a vertical drag stays the conversation's scroll.
    activeOffsetX: [-3, 3],
    failOffsetY: [-14, 14],
    maxPointers: 1,
    onActivate: (e) => {
      "worklet";
      dragging.value = true;
      follow(e.x);
    },
    onUpdate: (e) => {
      "worklet";
      follow(e.x);
    },
    onDeactivate: () => {
      "worklet";
      dragging.value = false;
      scheduleOnRN(settle);
    },
  });
  const tap = useTapGesture({
    onDeactivate: (e) => {
      "worklet";
      if (e.canceled) return;
      follow(e.x);
      scheduleOnRN(settle);
    },
  });
  const gesture = useExclusiveGestures(pan, tap);
  const fill = useAnimatedStyle(() => ({ width: THUMB / 2 + x.value * Math.max(0, track.value - THUMB) }));
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: x.value * Math.max(0, track.value - THUMB) }] }));
  const nudge = (by: number) => onChange(Math.min(max, Math.max(min, Number((value + by).toFixed(10)))));
  const keyDown = (event: KeyDownEvent) => {
    const action = sliderKeyAction(event.nativeEvent.code);
    if (!action) return;
    const next = sliderValueForKey(action, value, min, max, step);
    if (next !== value) onChange(next);
    // Android moves focus after dispatching the key; give it back once the press is handled.
    requestAnimationFrame(() => root.current?.focus());
  };
  return (
    <GestureDetector gesture={gesture}>
      <View
        ref={root}
        style={styles.slider}
        focusable
        nextFocusUp={focusId ?? undefined}
        nextFocusDown={focusId ?? undefined}
        nextFocusLeft={focusId ?? undefined}
        nextFocusRight={focusId ?? undefined}
        onKeyDown={keyDown}
        onLayout={(e) => {
          setWidth(e.nativeEvent.layout.width);
          track.value = e.nativeEvent.layout.width;
        }}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={part.label}
        accessibilityValue={{ text: part.shown }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) => nudge(e.nativeEvent.actionName === "increment" ? step : -step)}
      >
        <View style={[styles.rail, { backgroundColor: c.line2 }]} />
        {width > 0 ? (
          <>
            <Animated.View style={[styles.rail, { backgroundColor: c.ink }, fill]} />
            <Animated.View style={[styles.thumb, { borderColor: c.line2 }, thumb]} />
          </>
        ) : null}
      </View>
    </GestureDetector>
  );
}

function Field({
  part,
  onChange,
}: {
  part: Extract<BlockViewPart, { kind: "field" }>;
  onChange: (value: string) => void;
}) {
  const c = useColors();
  const big = part.input === "textarea";
  return (
    <View>
      <Label text={part.label} />
      <TextInput
        value={part.value}
        onChangeText={onChange}
        placeholder={part.placeholder}
        placeholderTextColor={c.faint}
        multiline={big}
        keyboardType={part.input === "number" ? "decimal-pad" : "default"}
        accessibilityLabel={part.label}
        style={[
          styles.field,
          fieldText("body"),
          { color: c.ink, backgroundColor: c.raised, borderColor: c.line2 },
          big ? styles.fieldBig : null,
        ]}
      />
    </View>
  );
}

function More({
  label,
  parts,
  values,
  accent,
}: {
  label: string;
  parts: BlockViewPart[];
  values: Values;
  accent: AgentColorName;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => {
          tapHaptic();
          setOpen((o) => !o);
        }}
        hitSlop={8}
        style={styles.moreHead}
      >
        <Text variant="footnote" tone="muted" style={styles.bold}>
          {open ? "▾" : "▸"} {label || t("mobile.blocks.more")}
        </Text>
      </Pressable>
      {open ? (
        <View style={styles.moreBody}>
          <Parts parts={parts} values={values} accent={accent} />
        </View>
      ) : null}
    </View>
  );
}

/** The block's answer, large. A value the server just drew rolls into place, the same moment for everyone. */
function Result({ label, text, change }: { label: string; text: string; change: BlockChange | undefined }) {
  const c = useColors();
  const reduced = useReducedMotion();
  const y = useSharedValue(0);
  const fade = useSharedValue(1);
  const first = useRef(true);
  const drawnAt = change?.drawn ? change.at : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new draw is a new `at`
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!drawnAt || reduced) return;
    y.value = withSequence(withTiming(-28, { duration: 0 }), withSpring(0, { stiffness: 260, damping: 14 }));
    fade.value = withSequence(
      withTiming(0, { duration: 0 }),
      withTiming(1, { duration: 260, easing: Easing.out(Easing.cubic) }),
    );
    haptics.success();
  }, [drawnAt]);
  const rolled = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }], opacity: fade.value }));
  return (
    <View style={[styles.result, { backgroundColor: c.sunken, borderColor: c.line }]}>
      <Text variant="footnote" tone="muted">
        {label}
      </Text>
      <Animated.View style={rolled}>
        <Text variant="title2" style={styles.number} accessibilityLiveRegion="polite">
          {text}
        </Text>
      </Animated.View>
    </View>
  );
}

/** A chart in the block, drawn like a message's chart, with a table fallback. */
function BlockChart({ part, accent }: { part: Extract<BlockViewPart, { kind: "chart" }>; accent: AgentColorName }) {
  const copy = useContext(Copy);
  const { t } = useTranslation();
  const c = useColors();
  const [table, setTable] = useState(false);
  const values = part.values;
  const spec: ChartSpec = {
    type: part.chart,
    title: part.label,
    labels: part.labels,
    series: [{ name: "", values }],
    ...(part.unit ? { unit: part.unit } : {}),
  };
  const enough =
    part.chart === "bar"
      ? values.length >= 1
      : values.length >= 2 && (part.chart !== "pie" || values.some((v) => v > 0));
  if (!values.length) return null;
  return (
    <View>
      {part.label ? <Label text={part.label} /> : null}
      <PinPart path={part.key} />
      {enough ? (
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel={t("mobile.chart.table")}
          accessibilityState={{ checked: table }}
          onPress={() => {
            haptics.selection();
            setTable((show) => !show);
          }}
          style={styles.switch}
        >
          <Text variant="subhead" tone="ink2" style={[styles.flex, styles.semi]}>
            {t("mobile.chart.table")}
          </Text>
          <ToggleSwitch value={table} />
        </Pressable>
      ) : null}
      {table || !enough ? (
        <ChartTable spec={spec} surface={c.sunken} bare />
      ) : (
        <ChartView spec={spec} accent={copy.accent || accent} still />
      )}
    </View>
  );
}

/** A slide or a moment opened full screen: a card a little roomier than one in the chat. */
const BIG_PAD = CARD_PAD + 4;

const styles = StyleSheet.create({
  body: { gap: 14, paddingHorizontal: 14, paddingTop: 6, paddingBottom: 14 },
  cut: { height: INLINE_HEIGHT, overflow: "hidden" },
  unmeasured: { maxHeight: INLINE_HEIGHT + PAST_RULE, overflow: "hidden" },
  fade: { position: "absolute", left: 0, right: 0, bottom: 0, height: 56 },
  more: { alignItems: "center", paddingBottom: 8 },
  foot: { gap: 8, padding: 12, borderTopWidth: StyleSheet.hairlineWidth },
  sent: { flexDirection: "row", alignItems: "center", gap: 8 },
  mark: { width: 5, height: 5 },
  broken: { gap: 2, padding: 14 },
  bold: { fontWeight: "600" },
  semi: { fontWeight: "500" },
  heading: { fontWeight: "600" },
  flex: { flex: 1 },
  number: { fontVariant: ["tabular-nums"], fontWeight: "600" },
  list: { gap: 2 },
  listRow: { flexDirection: "row", gap: 8 },
  label: { flexDirection: "row", alignItems: "baseline", gap: 12, marginBottom: 6 },
  slider: { height: 36, justifyContent: "center" },
  rail: { position: "absolute", left: 0, height: 6, borderRadius: 999, right: 0 },
  thumb: {
    position: "absolute",
    left: 0,
    width: THUMB,
    height: THUMB,
    borderTopLeftRadius: 8,
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
    borderBottomLeftRadius: 3,
    backgroundColor: "#ffffff",
    borderWidth: StyleSheet.hairlineWidth,
    boxShadow: "0px 2px 5px 0px rgba(23, 23, 22, 0.2)",
  },
  switch: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 36 },
  stats: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  stat: {
    flexGrow: 1,
    flexBasis: 96,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderBottomLeftRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  result: {
    alignItems: "center",
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 12,
    borderRadius: 14,
    borderBottomLeftRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  track: { height: 8, borderRadius: 999, overflow: "hidden" },
  fill: { height: "100%", borderRadius: 999 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  rowItem: { flexGrow: 1, flexBasis: 140, gap: 12 },
  card: {
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 14,
    borderBottomLeftRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  cardOn: { borderWidth: 1.6 },
  pressed: { opacity: 0.85 },
  cardHead: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", justifyContent: "space-between", gap: 8 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  field: {
    minHeight: 44,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  fieldBig: { minHeight: 88, textAlignVertical: "top" },
  moreHead: { alignSelf: "flex-start", minHeight: 28, justifyContent: "center" },
  moreBody: { gap: 10, marginTop: 6 },
  sayActions: { gap: 8 },
  sayRow: { flexDirection: "row", gap: 8 },
  sayCell: { flex: 1 },
  eyebrow: { fontWeight: "600", letterSpacing: 0.6, marginBottom: 4 },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  tag: { paddingHorizontal: 10, paddingVertical: 2, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  hook: { fontWeight: "700", letterSpacing: -0.2 },
  slidesWrap: { gap: 6 },
  slidesScroll: { marginHorizontal: -14 },
  slides: { gap: 8, paddingHorizontal: 14 },
  slide: {
    width: SLIDE,
    aspectRatio: 4 / 5,
    gap: 4,
    padding: 10,
    borderRadius: 12,
    borderBottomLeftRadius: 4,
    borderWidth: 1,
    overflow: "hidden",
  },
  slideBig: { gap: 8, padding: BIG_PAD, borderRadius: 20, borderBottomLeftRadius: 6 },
  slideTitle: { marginTop: "auto" },
  dots: { flexDirection: "row", justifyContent: "center", gap: 5 },
  dotSmall: { width: 5, height: 5, borderRadius: 3 },
  poster: {
    width: "100%",
    maxWidth: 300,
    aspectRatio: 4 / 5,
    gap: 10,
    padding: 16,
    borderRadius: 14,
    borderBottomLeftRadius: 4,
    borderWidth: 1,
    overflow: "hidden",
  },
  posterBig: { gap: 14, padding: 24, borderRadius: 20, borderBottomLeftRadius: 6 },
  posterEyebrow: { fontWeight: "600", letterSpacing: 0.6 },
  posterTitle: { marginTop: "auto", fontWeight: "800", letterSpacing: -0.4 },
  posterButton: {
    alignSelf: "flex-start",
    marginTop: "auto",
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
  },
  fields: { gap: 8 },
  copyHead: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 2 },
  copyBox: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderBottomLeftRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  timeline: { marginLeft: 5, borderLeftWidth: 2 },
  beat: { gap: 2, paddingLeft: 14, paddingVertical: 8 },
  dot: { position: "absolute", left: -6, top: 13, width: 10, height: 10, borderRadius: 5 },
  time: { fontVariant: ["tabular-nums"] },
  beatBig: {
    gap: 8,
    padding: BIG_PAD,
    borderRadius: 16,
    borderBottomLeftRadius: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  screen: {
    alignSelf: "flex-start",
    marginTop: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  vtWrap: { gap: 8 },
  vtCard: {
    width: 216,
    borderRadius: 14,
    borderWidth: 1,
    overflow: "hidden",
  },
  vtMedia: {
    height: 156,
    backgroundColor: "#0b0b0b",
    overflow: "hidden",
  },
  vtBadges: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    padding: 8,
  },
  vtAspectBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: "rgba(11,11,11,0.72)",
  },
  vtBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  vtBody: { flex: 1, padding: 10, gap: 6 },
  vtFoot: { marginTop: "auto", paddingTop: 4 },
  vtRef: { alignSelf: "flex-start" },
  slidesHead: { gap: 8 },
  slideHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 },
  slideEditedPill: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999 },
  slideArtBox: { marginTop: 4, paddingTop: 6, borderTopWidth: StyleSheet.hairlineWidth },
  posterWrap: { gap: 6 },
  copyWrap: { gap: 4 },
  copyTitleRow: { flex: 1, flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 },
  copyActs: { flexDirection: "row", alignItems: "center", gap: 2 },
  tlWrap: { gap: 8 },
  tlHead: { gap: 8 },
  tlTitleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  tlControls: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  pacePill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  beatTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  stagePill: { paddingHorizontal: 6, paddingVertical: 1, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  prompterBox: { gap: 12, padding: 14, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  prompterLine: { lineHeight: 26 },
  ideasWrap: { gap: 10 },
  ideasHead: { gap: 2 },
  filterRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  filterPill: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  ideasList: { gap: 10 },
  ideaCard: { gap: 6, padding: 12, borderRadius: 14, borderWidth: 1 },
  ideaTop: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  ideaBadges: { flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 6 },
  checkBox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  ideaFoot: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 2,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  ideasActions: { gap: 8 },
  ideasCount: { textAlign: "center" },
  hooksWrap: { gap: 8 },
  hooksHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  hookPills: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  hookPill: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  hookPreview: { padding: 12, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  igCard: { gap: 10, padding: 12, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
  igHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  igAva: { width: 22, height: 22, borderRadius: 11 },
  igStage: { aspectRatio: 4 / 5, gap: 8, padding: 16, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  igTag: {
    alignSelf: "flex-start",
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  igNav: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  igDots: { flexDirection: "row", alignItems: "center", gap: 5 },
  igDot: { height: 6, borderRadius: 3 },
  igCap: { gap: 4 },
  cutStage: { gap: 8, padding: 11, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  cutBurned: { alignSelf: "flex-start", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  cutTrack: { height: 6, borderRadius: 3, overflow: "hidden" },
  cutFill: { height: "100%", borderRadius: 3 },
  tlBeatWrap: { flexDirection: "row", alignItems: "center", gap: 6 },
  tlFlagBtn: { paddingRight: 4 },
  hookRightMeta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  hookPillInner: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowCarouselWrap: { gap: 8 },
  rowCarouselScroll: { marginHorizontal: -14 },
  rowCarousel: { gap: 10, paddingHorizontal: 14 },
});
