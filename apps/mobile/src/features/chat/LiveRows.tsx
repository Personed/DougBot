import { elapsedClock, type LiveRun, type TypingWho, usesBrowser, type WorkView } from "@talos/client";
import {
  type ActivityEntry,
  activitySentence,
  activityVerb,
  barAsking,
  barConsultTime,
  barElapsed,
  barFaces,
  barWords,
  bothAtIt,
  type ConsultWithDetails,
  facesOf,
  listNames,
  peopleGroups,
  someoneTypes,
} from "@talos/client/lib/activity";
import { agentGrammar } from "@talos/client/lib/grammar";
import { isRightHand } from "@talos/client/lib/right-hand";
import { calmChat, simpleScreens } from "@talos/client/lib/simple-mode";
import { barStep, liveCalmSummary } from "@talos/client/lib/work";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Pressable,
  Text as RNText,
  ScrollView,
  type StyleProp,
  StyleSheet,
  type TextLayoutEvent,
  type TextStyle,
  View,
} from "react-native";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  ZoomIn,
} from "react-native-reanimated";
import { useLoop } from "@/agent/loop";
import { useOrg } from "@/providers/org";
import { Button, CHROME_MAX_SCALE, haptics, Icon, PixelStop, Text, useReducedMotion, useTheme } from "@/ui";
import { DougFace } from "@/ui/motion/DougFace";
import { useLightMotion } from "@/ui/motion/light";
import { AgentFace, AgentWho, Face } from "../shared/Face";
import { useDirectory, useNow } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { showActionSheet } from "../shared/PickerSheet";
import {
  awayRun,
  type LineDrawn,
  type LineWords,
  leavingWords,
  lineFit,
  markedParts,
  markName,
  narrowDrawn,
  PHRASE_FADE_MS,
  type PhraseTurn,
  soloRunCount,
  stopNeedsChoice,
  turnPhrase,
  workingEntries,
} from "./logic";
import { StepsSheet } from "./StepsSheet";
import type { PlanStep } from "./steps-timeline";
import { WaitMark } from "./WaitMark";
import { CalmWorkTask } from "./WorkLine";

/** The runs at work in their browser, one per agent: each gets its browser card. */
export function browsingRuns(runs: LiveRun[]): LiveRun[] {
  const seen = new Set<string>();
  return runs.filter((r) => {
    if (r.status === "failed" || !usesBrowser(r) || seen.has(r.agentId)) return false;
    seen.add(r.agentId);
    return true;
  });
}

/**
 * The working line, as the web's activity bar above the composer (ChannelPage `ActivityBar`,
 * WorkingLine.tsx, `.ac-typing[data-active]`), one for everyone at work here and the one thing that says so while
 * their words wait for their replies (which show whole, once posted): a low glass pill as wide as the box under it
 * whatever it says, with a dithered band sweeping in the first agent's color behind it while agents work; a few small
 * faces, each on a plate and popping in (an agent on its own asking another shows both, with an arrow; three dots
 * first while only people type); one line with names in ink, crossfading whenever it changes ("Theo e mais 2 estão
 * trabalhando · Marina está digitando…"), who records a voice message last, after three bars and their faces ("Rui
 * está gravando áudio…"); the clock of a question that is out. One agent on its own: its face, its step after its
 * name ("escrevendo…" while it writes) with its time right after it ("16 s"), whoever types or records beside it,
 * then "Parar". Once that agent has called a tool, a tap on its words opens its steps in a sheet, the reply's own block
 * already open, as the web's `BarStep` opens them over the bar: they stay folded behind this one line until asked for.
 * Nothing moves with Reduce Motion or off screen.
 */
export function WorkingLine({
  runs,
  approvalWaits,
  consults,
  typing,
  onOpenBrowser,
  onSeeConsult,
  stop,
  rest: idle = null,
  onIdea,
  plans,
  inline = false,
  busy = false,
  busyAgentId = null,
  busyWork = null,
}: {
  runs: LiveRun[];
  approvalWaits?: LiveRun[];
  consults: ConsultWithDetails[];
  /** "Ver" on a question or hand-off out from here: the two agents' talk (ADR 0095 addendum). */
  onSeeConsult?: (consultationId: string) => void;
  /** The people typing or recording here (never me). */
  typing: TypingWho[];
  /** An agent in its browser: tapping the line opens its card in the conversation. */
  onOpenBrowser?: (agentId: string) => void;
  /**
   * "Parar", the word, last in the line: the runs here the person may stop. The line is the one place that stops
   * (the composer keeps only its send), so the state and its action read together.
   */
  stop?: { runs: LiveRun[]; onStop: (run: LiveRun) => void; about?: RunAbout } | undefined;
  /** What the line holds while nobody works here: a return (`ReturnLine`). Work comes first. */
  rest?: ReactNode;
  /** The steps sheet's "Dar uma ideia": the field takes the focus (what is sent reaches the run). */
  onIdea?: () => void;
  /** A run's plan as the server counts it (`WorkingRun.work.plan`, "2 de 4" after its step) and what it says it does. */
  plans?: ReadonlyMap<
    string,
    | {
        plan: { done: number; total: number } | null;
        label: string | null;
        title?: string | null;
        steps?: readonly PlanStep[] | null;
      }
    | undefined
  >;
  /** In the conversation's timeline, under the agent's last message (the redesign): its words' inset, no dock. */
  inline?: boolean;
  /** A long work here is at work or in line (`workKeepsBusy`): calm chat's dots show for it too. */
  busy?: boolean;
  busyAgentId?: string | null;
  /** That long work: calm chat's line says the task it is on (`CalmWorkTask`, ADR 0121 addendum 2026-12-11). */
  busyWork?: WorkView | null;
}) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const { org } = useOrg();
  const { colors: c } = useTheme();
  const reduced = useReducedMotion();
  const agentName = (id: string) => dir.agentById.get(id)?.name ?? t("channel.unknownAgent");
  const entries = workingEntries(runs, consults, agentName, typing, (id) => dir.memberById.get(id)?.name);
  const asking = barAsking(entries);
  const agents = entries.filter((e) => e.type === "agent");
  const lead = agents[0];
  // The time is one agent's: with several at work the line can't say whose.
  const solo = agents.length === 1 ? lead : undefined;
  // One clock for the time and a question's clock, moving each second while one counts: a redraw in between (the
  // phrase turning, an event) reads the same second, so both step evenly; narrowing to one agent changes the pace, and a
  // new pace reads the clock afresh (`useNow`).
  const now = useNow(asking || solo ? 1000 : 60_000);
  // The run whose steps the sheet shows: by its id, so a later run never opens with it.
  const [stepsOf, setStepsOf] = useState<string | null>(null);
  const waitingRun = approvalWaits?.find((run) => run.runId === stepsOf);
  const waitingDetails = (
    <>
      {approvalWaits?.map((run) => (
        <Button
          key={run.runId}
          variant="secondary"
          size="sm"
          label={`${agentName(run.agentId)} · ${t("places.run.callState.waiting")}`}
          hint={t("mobile.vidro.chat.stepsTitle")}
          onPress={() => setStepsOf(run.runId)}
        />
      ))}
      {waitingRun ? (
        <StepsSheet
          run={waitingRun}
          agentId={waitingRun.agentId}
          agentName={agentName(waitingRun.agentId)}
          open
          onClose={() => setStepsOf(null)}
        />
      ) : null}
    </>
  );
  const rest = approvalWaits?.length ? (
    <>
      {idle}
      {waitingDetails}
    </>
  ) : (
    idle
  );
  // Calm chat's collapsible live reasoning + steps disclosure (docs/adr/doug-0046, addendum 2026-12-13).
  const [calmOpen, setCalmOpen] = useState(false);
  const botId = lead?.id ?? busyAgentId ?? null;
  const task = busyWork && busyWork.agentId === botId ? busyWork : null;
  if (org && calmChat(org) && (agents.length > 0 || busy)) {
    const liveRun = runs.find((r) => r.agentId === botId) ?? runs[0];
    const summary = !task && liveRun ? liveCalmSummary(t, liveRun, i18n.language, simpleScreens(org), now) : null;
    const livePlan = liveRun?.plan ?? [];
    return (
      <View style={inline ? styles.inline : styles.dock}>
        <Animated.View
          entering={reduced ? undefined : LINE_IN}
          exiting={reduced ? undefined : LINE_OUT}
          style={styles.calmWrap}
        >
          <View
            style={styles.calmBubble}
            accessible={!task && !summary?.hasDetails}
            accessibilityRole={!task && !summary?.hasDetails ? "text" : undefined}
            accessibilityLiveRegion="polite"
            accessibilityLabel={!task && !summary?.hasDetails ? (summary?.headline ?? t("channel.writing")) : undefined}
          >
            <HoppingBot agentId={botId} />
            <TypingDots color={c.greenText} calm />
            {task ? (
              <CalmWorkTask work={task} />
            ) : summary ? (
              summary.hasDetails ? (
                <Pressable
                  onPress={() => {
                    haptics.light();
                    setCalmOpen((was) => !was);
                  }}
                  hitSlop={8}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: calmOpen }}
                  style={({ pressed }) => [styles.calmToggle, pressed && styles.pressed]}
                >
                  <Text
                    variant="caption"
                    tone="muted"
                    numberOfLines={1}
                    maxFontSizeMultiplier={CHROME_MAX_SCALE}
                    style={styles.calmPhrase}
                  >
                    {summary.headline}
                  </Text>
                  <View style={calmOpen ? styles.calmChevOpen : undefined}>
                    <Icon name="right" size={12} color={c.faint} />
                  </View>
                </Pressable>
              ) : (
                <Text
                  variant="caption"
                  tone="muted"
                  numberOfLines={1}
                  maxFontSizeMultiplier={CHROME_MAX_SCALE}
                  style={styles.calmPhrase}
                >
                  {summary.headline}
                </Text>
              )
            ) : null}
          </View>
          {calmOpen && summary?.hasDetails ? (
            <View style={[styles.calmPanel, { borderLeftColor: c.line, backgroundColor: c.surface }]}>
              <ScrollView style={styles.calmScroll} nestedScrollEnabled>
                {summary.steps.map((s) => (
                  <View key={s.key} style={styles.calmStepRow}>
                    <Text
                      variant="caption"
                      style={[
                        styles.calmStepMark,
                        { color: s.state === "run" ? c.greenText : s.state === "fail" ? c.danger : c.faint },
                      ]}
                    >
                      {s.state === "done" ? "✓" : s.state === "fail" ? "!" : s.state === "run" ? "●" : "○"}
                    </Text>
                    <Text variant="caption" tone={s.state === "run" ? undefined : "muted"} style={styles.calmStepText}>
                      {s.label}
                    </Text>
                  </View>
                ))}
                {livePlan.map((item, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: ordered plan steps
                  <View key={`p:${i}`} style={styles.calmStepRow}>
                    <Text
                      variant="caption"
                      style={[styles.calmStepMark, { color: item.state === "now" ? c.greenText : c.faint }]}
                    >
                      {item.state === "done" ? "✓" : item.state === "now" ? "●" : "○"}
                    </Text>
                    <Text
                      variant="caption"
                      tone={item.state === "now" ? undefined : "muted"}
                      style={styles.calmStepText}
                    >
                      {item.text}
                    </Text>
                  </View>
                ))}
                {summary.reasoning ? (
                  <Text variant="caption" tone="muted" style={styles.calmReasoningText}>
                    {summary.reasoning}
                  </Text>
                ) : null}
              </ScrollView>
            </View>
          ) : null}
        </Animated.View>
        {waitingDetails}
      </View>
    );
  }
  if (entries.length === 0) return rest;
  // The one agent it speaks for; a question it asks keeps its own phrase.
  const away = awayRun(entries, runs);
  // What the run says it is doing (`WorkingRun.label`, the server's lay words) first, else its current step.
  const said = away ? plans?.get(away.runId)?.label?.trim() : undefined;
  const step =
    away && lead && !lead.consult ? said || barStep(t, away, i18n.language, now, !org || simpleScreens(org)) : null;
  const color = lead ? agentLook(dir.agentById.get(lead.id)).color : null;
  // One agent on two things at once (doug-0038): no one run's step or time, but how many ("Theo · 2 trabalhos").
  const many = away ? 0 : soloRunCount(entries, runs);
  // One agent at work says where its plan is ("2 de 4"), never a clock (the redesign's quiet line: the face above says
  // who); several agents keep how long.
  const plan = away && solo ? plans?.get(away.runId)?.plan : null;
  const took =
    away && solo
      ? plan && plan.total > 0
        ? t("mobile.vidro.chat.planStep", { done: plan.done, total: plan.total })
        : null
      : away
        ? barElapsed(t, entries, runs, now)
        : many > 1
          ? t("taskManager.tasks", { count: many })
          : null;
  // Who types or records beside that agent, after its time ("· Marina digitando · Rui gravando áudio…"): the names give
  // way first, never what they do.
  const groups = step === null ? [] : peopleGroups(entries);
  const also = groups.map((g, i) => ({
    kind: g.kind,
    names: listNames(t, g.names, markName),
    doing: `${activityVerb(t, { kind: g.kind })}${i === groups.length - 1 ? "…" : ""}`,
  }));
  const awayWords = [
    solo && step ? capitalizeFirst(step) : `${markName(lead?.name ?? "")} ${step}`,
    took,
    ...also.map((a) => `${a.names} ${a.doing}`),
  ];
  const sentence =
    step !== null
      ? awayWords.filter(Boolean).join(" · ")
      : [activitySentence(t, entries, markName), took].filter(Boolean).join(" · ");
  const label = markedParts(sentence)
    .map((p) => p.text)
    .join("");
  // A piece of the line, on one line, names in ink.
  const piece: LinePiece = (text, style, onTextLayout) => (
    <Text
      variant="caption"
      tone="muted"
      numberOfLines={1}
      maxFontSizeMultiplier={CHROME_MAX_SCALE}
      style={style}
      onTextLayout={onTextLayout}
    >
      {markedParts(text).map((p, i) =>
        p.agentId ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
          <RNText key={i} style={{ color: c.ink }}>
            <AgentWho agentId={p.agentId} name={p.text} size={13} lead={i === 0} />
          </RNText>
        ) : p.bold ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence, in order
          <RNText key={i} style={[styles.ink, { color: c.ink }]}>
            {p.text}
          </RNText>
        ) : (
          p.text
        ),
      )}
    </Text>
  );
  // A question at work keeps its clock; work handed off and a wait carry the lists' time ("22 min").
  const clock =
    asking && asking.kind !== "note" && !asking.wait && !asking.yours ? elapsedClock(now - asking.since) : null;
  const consultTime = barConsultTime(i18n.language, asking, now);
  const seeConsult = asking?.id && onSeeConsult ? () => onSeeConsult(asking.id as string) : undefined;
  const pop = reduced ? undefined : FACE_POP;
  const plate = [styles.tok, { backgroundColor: c.glassSolid }];
  // The agents at work open the pill with their faces. Who records shows after the words with their mark, and so does
  // who types beside them: their faces come and go with the phrase as it turns, so they don't pop in again at each turn.
  const faces = barFaces(entries);
  const groupFaces = (kind: "typing" | "recordingVoice") => {
    const who = facesOf(entries, kind);
    return who.length > 0 ? (
      <View style={styles.stack} importantForAccessibility="no-hide-descendants">
        {who.map((e, i) => (
          <View key={`g:${e.id}`} style={[plate, i > 0 ? styles.overlap : undefined]}>
            <Face who={{ type: "person", id: e.id }} size={18} />
          </View>
        ))}
      </View>
    ) : null;
  };
  // An agent working in its browser: the line says so, and a tap opens its browser card in the conversation.
  const browsing = browsingRuns(runs)[0];
  const openBrowser = browsing && onOpenBrowser ? () => onOpenBrowser(browsing.agentId) : undefined;
  // Its steps, once it has called a tool: the line's words open them (its browser, when it is in one, comes first).
  // The redesign opens the steps from "ver" as soon as one agent works (its sheet has Parar and "Dar uma ideia").
  const stepsRun = !browsing && step !== null && away ? away : undefined;
  const openSteps = stepsRun ? () => setStepsOf(stepsRun.runId) : undefined;
  const tap = openBrowser ?? openSteps;
  const stopHere = stop?.runs ?? [];
  return (
    <View style={inline ? styles.inline : styles.dock}>
      <Animated.View
        // In and out on an ease-out, under 200 ms: the line is chrome that comes and goes many times a day.
        entering={reduced ? undefined : LINE_IN}
        exiting={reduced ? undefined : LINE_OUT}
        // The redesign (rule 12): one plain line in the conversation, no plate, no band, no shadow.
        style={styles.pill}
        accessibilityLiveRegion="polite"
      >
        {color || !someoneTypes(entries) || bothAtIt(entries) ? null : <TypingDots color={c.muted} />}
        {/* One agent at work: its own live face (24 pt) in its run's kit state (docs/adr/doug-0083-bot-alive.md). */}
        {step !== null && solo && !asking ? (
          <View style={styles.liveFace} importantForAccessibility="no-hide-descendants">
            <AgentFace agentId={solo.id} channelId={away?.channelId} size={24} mode="run" />
          </View>
        ) : null}
        {faces.length > 0 && !(step !== null && solo && !asking) ? (
          <View style={styles.stack} importantForAccessibility="no-hide-descendants">
            {faces.map((e, i) => {
              const gap = i > 0 ? styles.overlap : undefined;
              if (e.type === "person")
                return (
                  <Animated.View key={`p:${e.id}`} entering={pop} style={[plate, gap]}>
                    <Face who={{ type: "person", id: e.id }} size={18} />
                  </Animated.View>
                );
              if (asking && e.consult === asking)
                return (
                  <Animated.View key={`c:${e.id}`} entering={pop} style={[styles.pair, gap]}>
                    <View style={plate}>
                      <AgentFace agentId={e.id} size={18} mode="idle" />
                    </View>
                    {/* What waits on me takes the arrow's place; a wait on someone else, the quiet clock. */}
                    {asking.yours ? (
                      <WaitMark size={8} />
                    ) : asking.wait ? (
                      <Icon name="clock" size={12} color={c.faint} />
                    ) : (
                      <Icon name="right" size={12} color={c.faint} />
                    )}
                    <View style={plate}>
                      <AgentFace agentId={asking.to} size={18} mode={asking.yours || asking.wait ? "idle" : "think"} />
                    </View>
                  </Animated.View>
                );
              return (
                <Animated.View key={`a:${e.id}`} entering={pop} style={[styles.liveFace, gap]}>
                  <AgentFace
                    agentId={e.id}
                    channelId={runs.find((r) => r.agentId === e.id)?.channelId}
                    size={24}
                    mode="run"
                  />
                </Animated.View>
              );
            })}
          </View>
        ) : null}
        {/* The words, read as one (its "Ver" is a button of its own). An agent in its browser:
            tapping opens it live. */}
        <Pressable
          disabled={!tap}
          onPress={tap}
          accessible
          accessibilityRole={tap ? "button" : "text"}
          accessibilityLabel={
            browsing
              ? `${label}. ${t("browser.watch.open")}`
              : stepsRun && lead
                ? `${label}. ${t("chat.work.block", agentGrammar(lead.name))}`
                : label
          }
          style={({ pressed }) => [styles.wordsTap, pressed && styles.pressed]}
        >
          {step !== null && lead ? (
            <AwayStep name={solo ? "" : lead.name} step={solo ? capitalizeFirst(step) : step} reduced={reduced} />
          ) : (
            <TurningWords
              entries={entries}
              piece={piece}
              reduced={reduced}
              faces={{ typing: groupFaces("typing"), voice: groupFaces("recordingVoice") }}
            />
          )}
          {took ? (
            <Text variant="caption" tone="faint" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.took}>
              · {took}
            </Text>
          ) : null}
          {also.map((a) => (
            <View key={a.kind} style={styles.also}>
              {piece(`· ${a.names}`, styles.shrink)}
              {piece(` ${a.doing}`)}
            </View>
          ))}
          {browsing ? (
            <View style={[styles.browser, { backgroundColor: c.raised }]}>
              <Icon name="globe" size={12} color={c.ink2} />
            </View>
          ) : null}
        </Pressable>
        {clock ? (
          <Text
            variant="caption"
            tone="muted"
            accessibilityLabel={t("chat.consult.clock", { time: clock })}
            style={styles.clock}
          >
            {clock}
          </Text>
        ) : null}
        {consultTime ? (
          <Text variant="caption" tone="faint" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.took}>
            · {consultTime}
          </Text>
        ) : null}
        {seeConsult ? (
          <Pressable
            onPress={seeConsult}
            accessibilityRole="button"
            hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
            style={({ pressed }) => [styles.see, pressed && styles.pressed]}
          >
            <Text variant="caption" tone="ink2" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.seeText}>
              {t("run.strip.see")}
            </Text>
          </Pressable>
        ) : null}
        {/* "ver" at the right opens the steps (rule 12), where "Parar" and "Dar uma ideia" are. */}
        {openSteps && !openBrowser ? (
          <Pressable
            onPress={openSteps}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.vidro.chat.seeSteps")}
            // "ver" is 18 by 16: the slop makes it the 44 a finger needs, every way.
            hitSlop={{ top: 14, bottom: 14, left: 13, right: 13 }}
            style={({ pressed }) => [styles.see, pressed && styles.pressed]}
          >
            <Text variant="caption" tone="faint" maxFontSizeMultiplier={CHROME_MAX_SCALE}>
              {t("mobile.vidro.chat.see")}
            </Text>
          </Pressable>
        ) : null}
        {/* "Parar" as a word, last: the one stop on screen while the rows are out of view (the row's tail has its own
            while it shows; the composer keeps only its send). With the steps a tap away, it lives in their sheet. */}
        {stop && stopHere.length > 0 && !openSteps ? (
          <LineStop runs={stopHere} onStop={stop.onStop} about={stop.about} place="word" />
        ) : null}
      </Animated.View>
      {waitingDetails}
      {lead && !waitingRun ? (
        <StepsSheet
          run={stepsRun}
          agentId={lead.id}
          agentName={lead.name}
          open={stepsRun?.runId === stepsOf}
          onClose={() => setStepsOf(null)}
          // Long work says its own name ("Relatório da semana") and its plan's steps; a run, what it was asked.
          plan={stepsRun ? (plans?.get(stepsRun.runId)?.steps ?? null) : null}
          about={(stepsRun ? (plans?.get(stepsRun.runId)?.title ?? stop?.about?.(stepsRun)) : undefined) ?? undefined}
          onIdea={onIdea}
          {...(stop && stepsRun && stopHere.some((r) => r.runId === stepsRun.runId)
            ? { onStop: () => stop.onStop(stepsRun) }
            : {})}
        />
      ) : null}
    </View>
  );
}

const LINE_EASE = Easing.bezier(0.23, 1, 0.32, 1);
const LINE_IN = FadeIn.duration(160).easing(LINE_EASE);
const LINE_OUT = FadeOut.duration(120).easing(LINE_EASE);
/** A face popping in on its plate. */
const FACE_POP = ZoomIn.springify().damping(11).stiffness(320).mass(0.6);

/**
 * "Parar": last in the requests' line's pill after a thin rule (while it takes the working line's place), or at the
 * end of the agent's live row (`place="row"`, no rule). One tap stops the agent, nothing asked, and "Parando…" while
 * it stops (in the row only its spinner, so the line keeps its width). 24 points drawn, 44 to the finger. With two
 * runs of one agent (doug-0038) the tap asks which, in the app's sheet (`stopNeedsChoice`).
 */
export function LineStop({
  runs,
  onStop,
  rule = true,
  place = "line",
  about,
}: {
  runs: LiveRun[];
  onStop: (run: LiveRun) => void;
  /** What each run was asked, to tell two of one agent's runs apart when choosing which to stop. */
  about?: RunAbout | undefined;
  /** The thin rule before it (left out after "Ver", which has its own, and in the row). */
  rule?: boolean;
  /** `word`: "Parar" written out, at the end of the working line (one word for every run it stops). */
  place?: "line" | "row" | "word";
}) {
  const { t, i18n } = useTranslation();
  const dir = useDirectory();
  const c = useTheme().colors;
  if (runs.length === 0) return null;
  const nameOf = (run: LiveRun) => dir.agentById.get(run.agentId)?.name ?? t("channel.unknownAgent");
  // Right away, nothing asked: what it did stays and "Continuar" picks it up again.
  const stopNow = (run: LiveRun) => {
    haptics.firm();
    onStop(run);
  };
  const live = runs.filter((r) => !r.stopping);
  // One agent on two things at once (docs/adr/doug-0038-parallel-work.md): one "Parar" asks which, each choice its
  // own run (what it was asked, else its step), and stopping all of it last.
  const choice = stopNeedsChoice(live);
  const choose = () => {
    const agents = new Set(live.map((r) => r.agentId));
    const only = live[0] && agents.size === 1 ? nameOf(live[0]) : null;
    const shown = showActionSheet(only ? t("mobile.chat.stopAgent", { name: only }) : t("run.stop"), [
      ...live.map((r) => {
        const what = about?.(r) ?? barStep(t, r, i18n.language);
        return { label: only ? what : `${nameOf(r)} · ${what}`, onPress: () => stopNow(r) };
      }),
      {
        label: only ? t("taskManager.actions.stopAllOf", { name: only }) : t("taskManager.actions.stopAll"),
        destructive: true,
        onPress: () => {
          for (const r of live) stopNow(r);
        },
      },
    ]);
    // No sheet to ask with (its host isn't mounted): the line's word stops what it says it stops.
    if (!shown) for (const r of live) stopNow(r);
  };
  if (place === "word") {
    const stopping = runs.some((r) => r.stopping);
    return (
      <>
        {rule ? <View style={[styles.sep, { backgroundColor: c.line }]} /> : null}
        {stopping && live.length === 0 ? (
          <View style={styles.stopping} accessible accessibilityLabel={t("run.stopping")}>
            <ActivityIndicator size="small" color={c.muted} />
          </View>
        ) : (
          <Pressable
            onPress={() => {
              if (choice) choose();
              else for (const r of live) stopNow(r);
            }}
            accessibilityRole="button"
            accessibilityLabel={choice ? t("run.stop") : live.map((r) => `${t("run.stop")} · ${nameOf(r)}`).join(", ")}
            // A 16-point word in a 28-point pill: 14 above and below makes the 44 a finger needs.
            hitSlop={{ top: 14, bottom: 14, left: 8, right: 8 }}
            style={({ pressed }) => pressed && styles.pressed}
          >
            {({ pressed }) => (
              <Text
                variant="caption"
                maxFontSizeMultiplier={CHROME_MAX_SCALE}
                style={[styles.ink, { color: pressed ? c.danger : c.ink }]}
              >
                {t("run.stop")}
              </Text>
            )}
          </Pressable>
        )}
      </>
    );
  }
  const inRow = place === "row";
  const shape = inRow ? styles.rowStop : styles.stop;
  if (choice) {
    // Two of one agent's runs: one stop that asks which, never two identical squares side by side.
    return (
      <>
        {rule ? <View style={[styles.sep, { backgroundColor: c.line }]} /> : null}
        <Pressable
          onPress={choose}
          accessibilityRole="button"
          accessibilityLabel={t("run.stop")}
          hitSlop={10}
          style={({ pressed }) => [shape, pressed && { backgroundColor: `${c.danger}1F` }]}
        >
          {({ pressed }) => <PixelStop size={11} color={pressed ? c.danger : c.muted} />}
        </Pressable>
      </>
    );
  }
  return (
    <>
      {rule ? <View style={[styles.sep, { backgroundColor: c.line }]} /> : null}
      {runs.map((r) =>
        r.stopping ? (
          <View
            key={r.runId}
            style={inRow ? styles.rowStop : styles.stopping}
            accessible
            accessibilityLabel={t("run.stopping")}
          >
            <ActivityIndicator size="small" color={c.muted} />
            {inRow ? null : (
              <Text variant="caption" tone="muted">
                {t("run.stopping")}
              </Text>
            )}
          </View>
        ) : (
          <Pressable
            key={r.runId}
            onPress={() => stopNow(r)}
            accessibilityRole="button"
            accessibilityLabel={`${t("run.stop")} · ${nameOf(r)}`}
            hitSlop={10}
            style={({ pressed }) => [shape, pressed && { backgroundColor: `${c.danger}1F` }]}
          >
            {({ pressed }) => <PixelStop size={11} color={pressed ? c.danger : c.muted} />}
          </Pressable>
        ),
      )}
    </>
  );
}

/** What a run was asked, on one short line (`runRequest`); null when it isn't known here. */
export type RunAbout = (run: LiveRun) => string | null;

type LinePiece = (text: string, style?: StyleProp<TextStyle>, onTextLayout?: (e: TextLayoutEvent) => void) => ReactNode;
/** The faces a group of people draws after its mark: who types, who records. */
type GroupFaces = { typing: ReactNode; voice: ReactNode };

/**
 * One agent at work, as the web's `BarStep`: its name in ink, never cut (it wraps onto a second line when the line is
 * that narrow), and its step ("Nina consultando o Email · …"), which gives way first when the line is short of room,
 * its time right after it; each new step fades in (a plain swap with Reduce Motion). The line's label says the whole
 * step.
 */
/** "lendo os posts" → "Lendo os posts": the line starts its sentence when no name comes before it. */
const capitalizeFirst = (text: string) => (text ? text.charAt(0).toLocaleUpperCase() + text.slice(1) : text);

function AwayStep({ name, step, reduced }: { name: string; step: string; reduced: boolean }) {
  return (
    <View style={styles.awayStep}>
      {name ? (
        <Text
          variant="caption"
          tone="ink"
          maxFontSizeMultiplier={CHROME_MAX_SCALE}
          style={[styles.ink, styles.awayName]}
        >
          {name}
        </Text>
      ) : null}
      <Animated.View key={step} entering={reduced ? undefined : FadeIn.duration(160)} style={styles.barStep}>
        <Text variant="caption" tone="muted" numberOfLines={1} maxFontSizeMultiplier={CHROME_MAX_SCALE}>
          {step}
        </Text>
      </Animated.View>
    </View>
  );
}

// The phrase turns as on the web (`.ac-turn`): the old one leaves upward while the new one comes up from below,
// crossfading, so some words always show; a short rise keeps both inside the pill.
const TURN = { duration: PHRASE_FADE_MS, easing: Easing.bezier(0.2, 0.7, 0.2, 1) };

/**
 * The phrase as it turns (`turnPhrase`): the one shown and, over it, the one leaving, the only two drawn. A phrase
 * keeps its key from coming in to leaving, so the words on screen are the ones that leave, at the widths they drew.
 * The first comes with the pill, and the words go with it at once; with Reduce Motion each phrase just takes the last
 * one's place.
 */
function TurningWords({
  entries,
  piece,
  reduced,
  faces,
}: {
  entries: ActivityEntry[];
  piece: LinePiece;
  reduced: boolean;
  /** Each group's faces, after its mark: who records, and who types beside them. */
  faces: GroupFaces;
}) {
  const { t } = useTranslation();
  const words = barWords(t, entries, markName);
  const [shown, setShown] = useState<PhraseTurn>(() => ({ now: words, was: null, n: 0, since: Date.now() }));
  const [, wake] = useState(0);
  const next = turnPhrase(shown, words, Date.now());
  if (next.shown !== shown) setShown(next.shown);
  const leaving = leavingWords(next.shown, reduced, Date.now());
  useEffect(() => {
    if (next.wait === 0) return;
    const timer = setTimeout(() => wake((k) => k + 1), next.wait);
    return () => clearTimeout(timer);
  }, [next.wait]);
  return (
    <View style={styles.words}>
      {leaving ? <BarWords key={shown.n - 1} words={leaving} piece={piece} faces={faces} leaving /> : null}
      <BarWords key={shown.n} words={shown.now} piece={piece} faces={faces} enter={shown.n > 0 && !reduced} />
    </View>
  );
}

/**
 * The line's words in the pieces that give way in turn (`barWords`): the agents' and the " · " after them, then
 * who is typing, then who records (after their mark and faces), whose names alone end in "…". Each piece that can end
 * in "…" keeps to the width it drew (`lineFit`), so what follows comes right after it; the agents' words cut to a
 * sliver leave the line.
 */
function BarWords({
  words: [agents, sep, typers, typing, voiceSep, recorders, recording],
  piece,
  faces,
  enter = false,
  leaving = false,
}: {
  words: LineWords;
  piece: LinePiece;
  faces: GroupFaces;
  /** Comes up from below. */
  enter?: boolean;
  /** Rises and fades over the phrase taking its place. */
  leaving?: boolean;
}) {
  const { colors: c } = useTheme();
  const [drawn, setDrawn] = useState<LineDrawn>({});
  // 0 below, 1 in place, 2 gone above.
  const at = useSharedValue(enter ? 0 : 1);
  useEffect(() => {
    at.value = withTiming(leaving ? 2 : 1, TURN);
  }, [leaving, at]);
  const turn = useAnimatedStyle(() => ({
    opacity: 1 - Math.abs(1 - at.value),
    transform: [{ translateY: 6 * (1 - at.value) }],
  }));
  const measure = (part: keyof LineDrawn) => (e: TextLayoutEvent) => {
    const width = e.nativeEvent.lines[0]?.width ?? 0;
    setDrawn((d) => narrowDrawn(d, part, width));
  };
  const fit = lineFit(drawn, Boolean(typing || recording));
  return (
    <Animated.View
      style={[styles.words, typing && recording ? styles.wrap : undefined, leaving && StyleSheet.absoluteFill, turn]}
    >
      {agents && fit.agents !== null ? (
        <View style={styles.agents}>
          {piece(agents, [styles.shrink, { maxWidth: fit.agents }], measure("agents"))}
          {sep ? piece(sep) : null}
        </View>
      ) : null}
      {typing && recording ? (
        <View style={[styles.group, styles.beforeMark, agents ? styles.afterWords : undefined]}>
          <TypingDots color={c.muted} />
          {faces.typing}
          <View style={[styles.people, styles.giveWay]}>
            {piece(typers, [styles.shrink, { maxWidth: fit.typers }], measure("typers"))}
            {piece(typing)}
            {voiceSep ? piece(voiceSep) : null}
          </View>
        </View>
      ) : typing ? (
        <View style={styles.people}>
          {piece(typers, [styles.shrink, { maxWidth: fit.typers }], measure("typers"))}
          {piece(typing)}
        </View>
      ) : null}
      {recording ? (
        <View style={[styles.group, agents && !typing ? styles.afterWords : undefined]}>
          <RecordingBars color={c.muted} />
          {faces.voice}
          <View style={[styles.people, styles.giveWay]}>
            {piece(recorders, [styles.shrink, { maxWidth: fit.recorders }], measure("recorders"))}
            {piece(recording)}
          </View>
        </View>
      ) : null}
    </Animated.View>
  );
}

/** One round of the typing dots and the recording bars. */
const MARK_ROUND_MS = 1200;

/**
 * Three bars rising and falling in turn while someone records a voice message (the web's `.ac-typing__bars`), where
 * the dots are for typing; still with Reduce Motion. On the UI thread (`useLoop`).
 */
function RecordingBars({ color }: { color: string }) {
  const reduced = !useLightMotion();
  const phase = useLoop(MARK_ROUND_MS, !reduced);
  return (
    <View style={styles.bars} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {[0.34, 0.75, 0.5].map((still, i) => (
        <RecordingBar key={still} color={color} phase={phase} index={i} still={reduced ? still : undefined} />
      ))}
    </View>
  );
}

function RecordingBar({
  color,
  phase,
  index,
  still,
}: {
  color: string;
  phase: SharedValue<number>;
  index: number;
  still: number | undefined;
}) {
  const rise = useAnimatedStyle(() => {
    if (still !== undefined) return { transform: [{ scaleY: still }] };
    // A 1.2 s round, each bar 0.2 s after the one before: tallest at 40% of its round.
    const at = (((phase.value * 1.2 - index * 0.2) % 1.2) + 1.2) % 1.2;
    const up = Math.max(0, 1 - Math.abs(at / 1.2 - 0.4) / 0.4);
    return { transform: [{ scaleY: 0.34 + 0.66 * up }] };
  });
  return <Animated.View style={[styles.bar, { backgroundColor: color }, rise]} />;
}

/** Small Pull-to-Refresh-style hopping mascot vertically centered with the calm typing dots (still with Reduce Motion). */
function HoppingBot({ agentId }: { agentId: string | null }) {
  const dir = useDirectory();
  const agent = agentId ? dir.anyAgent(agentId) : undefined;
  const isDoug =
    !agentId ||
    !agent ||
    isRightHand(agent) ||
    agent.name.trim().toLowerCase() === "doug" ||
    agent.handle?.toLowerCase() === "doug";
  const reduced = !useLightMotion();
  const phase = useLoop(1080, !reduced);
  const hop = useAnimatedStyle(() => {
    if (reduced) return { transform: [{ translateY: 0 }, { rotate: "0deg" }] };
    const t = Math.min(1, phase.value / 0.56);
    const wave = Math.sin(t * Math.PI);
    return {
      transform: [{ translateY: -3 * wave }, { rotate: `${(-7 * wave).toFixed(2)}deg` }],
    };
  });
  return (
    <Animated.View
      style={[styles.calmBot, hop]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {isDoug ? (
        <DougFace size={12} art="head" face="thinking" alive />
      ) : (
        <AgentFace agentId={agentId} size={12} mode="think" />
      )}
    </Animated.View>
  );
}

/**
 * Three dots rising in turn while only people type (the web's `.ac-typing__dots`); still with Reduce Motion. On the
 * UI thread (`useLoop`).
 */
function TypingDots({ color, calm = false }: { color: string; calm?: boolean }) {
  const reduced = !useLightMotion();
  const phase = useLoop(MARK_ROUND_MS, !reduced);
  return (
    <View
      style={[styles.dots, calm && styles.dotsCalm]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {[0, 1, 2].map((i) => (
        <TypingDot key={i} color={color} phase={phase} index={i} still={reduced} calm={calm} />
      ))}
    </View>
  );
}

function TypingDot({
  color,
  phase,
  index,
  still,
  calm = false,
}: {
  color: string;
  phase: SharedValue<number>;
  index: number;
  still: boolean;
  /** Calm chat's floating dots: 6-point dots. */
  calm?: boolean;
}) {
  const rise = useAnimatedStyle(() => {
    // A 1.2 s round, each dot 0.15 s after the one before: up and bright at 30% of its round.
    const at = (((phase.value * 1.2 - index * 0.15) % 1.2) + 1.2) % 1.2;
    const up = still ? 0 : Math.max(0, 1 - Math.abs(at / 1.2 - 0.3) / 0.3);
    return calm
      ? { opacity: 0.35 + 0.65 * up, transform: [{ translateY: -3.5 * up }, { scale: 0.85 + 0.3 * up }] }
      : { opacity: 0.4 + 0.6 * up, transform: [{ translateY: -2 * up }] };
  });
  return <Animated.View style={[styles.dot, calm && styles.dotCalm, { backgroundColor: color }, rise]} />;
}

const styles = StyleSheet.create({
  // Calm chat's agent at work: hopping Doug head, pulsing dots, live reasoning/step headline and collapsible panel.
  calmWrap: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    gap: 6,
  },
  calmBubble: {
    alignSelf: "flex-start",
    maxWidth: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 20,
  },
  calmToggle: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 1,
    minWidth: 0,
  },
  calmPhrase: { flexShrink: 1, minWidth: 0 },
  calmChevOpen: { transform: [{ rotate: "90deg" }] },
  calmPanel: {
    maxWidth: "100%",
    borderLeftWidth: 2,
    borderTopRightRadius: 8,
    borderBottomRightRadius: 8,
    paddingVertical: 8,
    paddingHorizontal: 10,
  },
  calmScroll: { maxHeight: 180 },
  calmStepRow: { flexDirection: "row", alignItems: "flex-start", gap: 6, marginBottom: 4 },
  calmStepMark: { width: 12, textAlign: "center", fontSize: 10, lineHeight: 16 },
  calmStepText: { flex: 1, lineHeight: 16 },
  calmReasoningText: { lineHeight: 17, marginTop: 4 },
  calmBot: { width: 12, height: 12, alignItems: "center", justifyContent: "center" },
  dotsCalm: { height: 14, alignItems: "center", gap: 5 },
  dotCalm: { width: 6, height: 6, borderRadius: 3 },
  // A stop at a row's end never raises the line it ends (24 points drawn in a 16-point line).
  rowStop: {
    width: 24,
    height: 24,
    marginVertical: -4,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
  },
  // As wide as the box under it, its edges on the box's, whatever it says: a turning phrase or a face coming and going
  // never moves its edge.
  // Under the last message, from the words' edge (the face's column and its gap: 10 + 24 + 8).
  dock: { paddingBottom: 6, paddingLeft: 32 },
  // In the timeline (the mockups' `.inline-live`): on the words' column, a little under the message.
  inline: { paddingTop: 4 },
  pill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    // One line, a second only for a name that needs it.
    minHeight: 28,
    paddingVertical: 2,
    paddingHorizontal: 2,
  },
  stack: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
  liveFace: { flexShrink: 0, alignItems: "center", justifyContent: "center" },
  tok: { padding: 1.5, borderRadius: 7 },
  pair: { flexDirection: "row", alignItems: "center", gap: 1 },
  overlap: { marginLeft: -6 },
  dots: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 },
  dot: { width: 4, height: 4, borderRadius: 2 },
  bars: { flexDirection: "row", alignItems: "center", gap: 2, height: 12, flexShrink: 0 },
  bar: { width: 3, height: 12, borderRadius: 1.5, opacity: 0.7 },
  // Who records, as a group: the mark, the faces, then the words, keeping their width as who types does (the agents'
  // words give way first), the names alone ending in "…". Who types beside them is a group too.
  group: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" },
  // Inside each piece's own width, which never grows past the line.
  beforeMark: { paddingRight: 4 },
  afterWords: { paddingLeft: 4 },
  giveWay: { flexShrink: 1, minWidth: 0 },
  // Beside who types, who records goes on a line of their own when one is short of room: every verb stays whole.
  wrap: { flexWrap: "wrap" },
  // The words take what the marks and the stop leave, so the globe after them stays put while they turn. Who is
  // typing keeps its width: the agents' words before it end in "…" first (the " · " after them goes with their
  // last bit, so it never opens the line), then the names, never what they do.
  words: { flex: 1, flexDirection: "row" },
  agents: { flexDirection: "row", flexShrink: 1, overflow: "hidden" },
  people: { flexDirection: "row", maxWidth: "100%" },
  shrink: { flexShrink: 1 },
  // One agent: its name, then its step, which gives way first (cut with "…", the line's label says it whole).
  awayStep: { flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 1, minWidth: 0 },
  awayName: { flexShrink: 1 },
  // Its own width, so the time follows the words instead of floating after a fixed gap.
  barStep: { flexShrink: 1000, minWidth: 0 },
  // Who types beside it, after its time: it gives way before the step does, its names first.
  also: { flexDirection: "row", flexShrink: 4, minWidth: 0 },
  wordsTap: { flexDirection: "row", alignItems: "center", gap: 6, flex: 1, minWidth: 0 },
  browser: {
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    width: 22,
    height: 22,
    borderRadius: 999,
  },
  ink: { fontWeight: "600" },
  took: { fontVariant: ["tabular-nums"] },
  // "Ver" after a hand-off's time: the two agents' talk.
  see: { marginLeft: 8, justifyContent: "center" },
  seeText: { fontWeight: "600" },
  clock: { fontWeight: "600", fontVariant: ["tabular-nums"] },
  pressed: { opacity: 0.6 },
  sep: { width: StyleSheet.hairlineWidth * 2, height: 16, marginLeft: 4, marginRight: 2 },
  // Last in the pill, in its round end: 2px from the edge all around.
  stop: { width: 24, height: 24, marginRight: -6, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  stopping: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 },
});
