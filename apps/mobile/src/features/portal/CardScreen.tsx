import type { PlanCard, PortalComment, PortalPlan, PortalType } from "@talos/client";
import {
  useDeletePortalCard,
  useMovePortalCardState,
  usePortalBoard,
  usePortalCardThread,
  usePortalComments,
  usePortalJob,
  usePortalPlan,
  usePortalTasks,
  useSavePortalCard,
} from "@talos/client";
import { mayAsk } from "@talos/client/lib/audience";
import { linkPill } from "@talos/client/lib/link-pills";
import {
  PORTAL_SEND_FILES,
  PORTAL_TYPES,
  portalArticle,
  portalCardAddress,
  portalChecks,
  portalClientName,
  portalDayOf,
  portalLink,
  portalOrderAt,
  portalSendDate,
  portalTaskNumbers,
  portalTextParts,
  portalTimeOf,
  portalWhen,
  portalWriterName,
} from "@talos/client/lib/portal";
import { rightHandOf } from "@talos/client/lib/right-hand";
import * as Clipboard from "expo-clipboard";
import { LinearGradient } from "expo-linear-gradient";
import { useHeaderHeight } from "expo-router/react-navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Alert,
  Platform,
  Pressable,
  RefreshControl,
  Text as RNText,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";
import { DB_FONTES } from "@/brand/tokens";
import { openLink } from "@/lib/open-link";
import { serverUrl } from "@/lib/server";
import { useOrg } from "@/providers/org";
import {
  Button,
  Chip,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  Icon,
  IconButton,
  Text,
  useFieldText,
  useTheme,
  useToast,
} from "@/ui";
import { GlassCard } from "@/ui/GlassCard";
import { glassInk, glassLook } from "@/ui/glass-look";
import { LimeInput } from "@/ui/LimeInput";
import { router, useClearBarTop } from "@/ui/navigation";
import { requestComposerText } from "../chat/composer-request";
import { LinkPillText } from "../chat/LinkPillText";
import { chatHref } from "../links/logic";
import { useOpenDm } from "../new/useOpenDm";
import { Face } from "../shared/Face";
import { useColors, useDirectory, useMeId, useOrgId, usePullRefresh, useWhen } from "../shared/hooks";
import { pickOne, showActionSheet } from "../shared/PickerSheet";
import { PromptForm } from "../shared/PromptForm";
import { PushedHeader, successHaptic } from "../shared/parts";
import { SheetHostProvider, useSheet } from "../shared/SheetHost";
import { DateSheet, LabelsSheet, MembersSheet, useAddCardFiles, useCardPatch } from "./CardEdit";
import { usePortalFailed, usePortalRights, usePortalWords, useSendCard } from "./hooks";
import {
  allPlanCards,
  boxDay,
  cardLabels,
  commentsNewestFirst,
  fileKind,
  findItem,
  inPortalApproval,
  LABEL_COLOR,
  LABEL_INK,
  listsFor,
  otherTeamColumn,
  readinessOf,
  sendProblemOf,
  stageDot,
  typeTag,
} from "./model";
import { PostPanel } from "./PostPanel";
import { FileStrip, InPortalApprovalBadge } from "./parts";
import type { PortalWords } from "./words";

/**
 * One card of a client's board (ADR 9001 §8) on the phone, doing everything the web's card dialog does: its files
 * (pictures and videos, each opening full screen; added from the phone, put in order, taken off), the description,
 * where it is and its list, its title, stage, type, both dates with the post's time, labels, task and members, whether
 * it is finished, the checklist (ticked, added to, taken from), the caption, and what was said about it. Whoever may
 * give agents work changes it and sends it for approval; once sent, the post's own panel takes over (its state at the
 * portal, scheduling, approving for the client). Anyone who may post comments. "…" copies its link or deletes it.
 */
export function CardScreen({ client, cardId }: { client: string; cardId: string }) {
  return (
    <SheetHostProvider>
      <CardPage client={client} cardId={cardId} />
    </SheetHostProvider>
  );
}

function CardPage({ client, cardId }: { client: string; cardId: string }) {
  const w = usePortalWords();
  const c = useColors();
  // The glass bar's room: the bar is transparent everywhere (`PushedHeader glass`), so the page starts under it by its
  // own padding, the stack's reported height (on iOS never less than the status bar and a bar: `useClearBarTop`).
  const reported = useHeaderHeight();
  const iosTop = useClearBarTop();
  const headerTop = Platform.OS === "ios" ? iosTop : reported;
  const orgId = useOrgId();
  const plan = usePortalPlan(orgId, client);
  const board = usePortalBoard(orgId, client);
  const pull = usePullRefresh(() => Promise.all([plan.refetch(), board.refetch()]));
  const card = allPlanCards(plan.data).find((x) => x.id === cardId) ?? null;
  if (!card || !plan.data) {
    return (
      <View style={[styles.fill, { backgroundColor: c.grouped }]}>
        <PushedHeader title="" solid={false} grouped />
        <View style={styles.center}>
          {plan.isLoading ? (
            <ActivityIndicator color={c.muted} />
          ) : (
            <Text tone="muted" style={styles.centerText}>
              {w.notFound}
            </Text>
          )}
        </View>
      </View>
    );
  }
  const post = card.item ? findItem(board.data, card.item) : null;
  // Where the card lives, as the mockups' editor's small line over it: "SEMANA 1 · CRONOGRAMA". A list's name's first
  // part ("Semana 1" of "Semana 1 · Lançamento"): the line fits beside the menu.
  const listName =
    plan.data.lists
      .find((l) => l.id === card.list)
      ?.name.split(" · ")[0]
      ?.trim() || null;
  const where = [listName, card.material ? w.tabs.materials : w.tabs.plan].filter(Boolean).join(" · ");
  return (
    <View style={styles.fill}>
      <PushedHeader
        glass
        title={
          <RNText numberOfLines={1} style={[styles.eyebrow, { color: c.muted }]}>
            {where.toLocaleUpperCase()}
          </RNText>
        }
        right={<CardMenu w={w} card={card} />}
      />
      <ScrollView
        // The padding holds the bar's room; the system's own inset under a transparent bar would add it twice.
        contentInsetAdjustmentBehavior="never"
        keyboardDismissMode="interactive"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
        contentContainerStyle={[styles.page, { paddingTop: headerTop + 6 }]}
      >
        <View style={[styles.pad, styles.parts]}>
          {/* The editor's head as one block (the mockups' `.cdb`, 12 apart): title, tags, days and description. */}
          <View style={styles.editorHead}>
            <CardTop w={w} card={card} plan={plan.data} />
            <Description w={w} card={card} />
          </View>
          <Checklist w={w} card={card} />
          <Comments w={w} card={card} />
          <FileStrip files={card.files} inReview={card.review?.files} />
          {post ? (
            <PostPanel client={client} item={post.item} column={post.column} caption={!card.caption} />
          ) : (
            <Actions w={w} card={card} />
          )}
          <AskAboutCard card={card} />
          <Words w={w} card={card} />
          <Files w={w} card={card} />
          <Facts w={w} card={card} plan={plan.data} />
        </View>
      </ScrollView>
    </View>
  );
}

/**
 * The card's facts, each changed in place as on the web's card: its title, stage (A produzir or Em produção while the
 * team has it; the portal's once it was sent), list, type, the post's day and time, the production day, labels, task,
 * members and whether it is finished. Whoever can't change the board reads them.
 */
/**
 * Everything a card's facts change, for the compact top and the short list under it: its title, stage, list, type,
 * dates, labels and members, each through the same sheets and patches as before.
 */
function useCardEdits(w: PortalWords, card: PlanCard, plan: PortalPlan) {
  const { i18n } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const toast = useToast();
  const failed = usePortalFailed();
  const sheet = useSheet();
  const { patch } = useCardPatch(card.id);
  const move = useMovePortalCardState(orgId, card.client);
  const { changes } = usePortalRights();
  const [picking, setPicking] = useState(false);
  const task = portalTaskNumbers(usePortalTasks(orgId, card.task !== null).data).get(card.id);
  const lists = listsFor(plan, card);
  const listName = plan.lists.find((l) => l.id === card.list)?.name ?? w.noList;
  const names = card.members
    .map((id) => dir.memberById.get(id)?.name ?? dir.anyAgent(id)?.name ?? null)
    .filter((n): n is string => Boolean(n));
  const labels = cardLabels(card, plan.labels);
  const moveTo = (list: string | null) => {
    setPicking(false);
    if (list === card.list) return;
    const others = (plan.lists.find((l) => l.id === list)?.cards ?? plan.unlisted).filter((x) => x.id !== card.id);
    patch({ list, order: portalOrderAt(others, others.length) });
  };
  const produce = portalWhen(i18n.language, card.produceOn);
  const postOn = portalWhen(i18n.language, card.postOn);
  // The team's own stage is the person's to change while the card is the team's; the portal moves it after.
  const teamStage = changes && !card.item && !card.material && (card.stage === "todo" || card.stage === "doing");
  const pickStage = async () => {
    const key = await pickOne({
      title: w.edit.stagePick,
      options: (["todo", "doing"] as const).map((s) => ({ key: s, label: w.columns[s] })),
      value: card.state,
    });
    if (key !== "todo" && key !== "doing") return;
    if (key === card.state && card.stage === key) return;
    move.mutate(
      { cardId: card.id, state: key },
      { onSuccess: () => toast({ title: w.edit.stageSet(w.columns[key]), icon: "check" }), onError: failed },
    );
  };
  const pickType = async () => {
    const key = await pickOne({
      title: w.type,
      options: PORTAL_TYPES.map((t) => ({ key: t, label: w.types[t] })),
      value: card.type,
    });
    const type = PORTAL_TYPES.find((t) => t === key);
    if (!type || type === card.type) return;
    patch({ type: type as PortalType }, () => toast({ title: w.edit.typeSet(w.types[type]), icon: "check" }));
  };
  const editTitle = () =>
    sheet.open(
      <PromptForm
        title={w.edit.renameTitle}
        placeholder={w.cardTitle}
        submitLabel={w.save}
        initial={card.title}
        limit={{ max: 120 }}
        onSubmit={(text) => {
          if (!text || text === card.title) {
            sheet.close();
            return;
          }
          patch({ title: text }, () => {
            sheet.close();
            successHaptic();
            toast({ title: w.edit.renamed, icon: "check" });
          });
        }}
      />,
    );
  const editPostDate = () =>
    sheet.open(
      <DateSheet
        title={w.postOn}
        day={portalDayOf(card.date)}
        time={portalTimeOf(card.date) ?? "09:00"}
        onSave={(day, time) => {
          const date = day ? portalSendDate(day, time) : null;
          if (date === card.date) return;
          patch({ date }, () =>
            toast({
              title: date ? w.dateSet(portalWhen(i18n.language, date) ?? date) : w.dateCleared,
              icon: "check",
            }),
          );
        }}
      />,
    );
  const editProduce = () =>
    sheet.open(
      <DateSheet
        title={w.produceOn}
        day={card.produceOn}
        onSave={(day) => {
          if (day === card.produceOn) return;
          patch({ produceOn: day }, () =>
            toast({
              title: day ? w.edit.produceSet(portalWhen(i18n.language, day) ?? day) : w.edit.produceCleared,
              icon: "check",
            }),
          );
        }}
      />,
    );
  const datesEditable = changes && !card.item;
  const openLabels = () => sheet.open(<LabelsSheet client={card.client} cardId={card.id} />);
  const openMembers = () => sheet.open(<MembersSheet client={card.client} cardId={card.id} />);
  return {
    changes,
    teamStage,
    datesEditable,
    lists,
    listName,
    names,
    labels,
    picking,
    setPicking,
    moveTo,
    produce,
    postOn,
    task,
    patch,
    pickStage,
    pickType,
    editTitle,
    editPostDate,
    editProduce,
    openLabels,
    openMembers,
  };
}

/** The card's other facts, in a short list under its top: its list, members, task and whether it is finished. */
function Facts({ w, card, plan }: { w: PortalWords; card: PlanCard; plan: PortalPlan }) {
  const e = useCardEdits(w, card, plan);
  const { changes, lists, listName, names, picking, setPicking, moveTo, task, patch } = e;
  return (
    <View>
      <GroupedList>
        <GroupedRow
          label={w.list}
          value={listName}
          {...(changes && lists.length > 0 ? { menu: true, onPress: () => setPicking(!picking) } : {})}
        />
        {picking
          ? [
              ...lists.map((l) => ({ id: l.id as string | null, name: l.name })),
              ...(card.material ? [] : [{ id: null, name: w.noList }]),
            ].map((l) => (
              <GroupedRow
                key={l.id ?? "none"}
                label={l.name}
                checked={l.id === card.list}
                onPress={() => moveTo(l.id)}
              />
            ))
          : null}
        <GroupedRow
          label={w.members}
          {...(names.length > 0
            ? {
                sub: names.map((n, i) => (i === 0 ? `${n} (${w.responsible})` : n)).join(", "),
                subLines: 3,
              }
            : { value: w.edit.membersNone })}
          {...(changes ? { chevron: true, onPress: e.openMembers } : {})}
        />
        {task !== undefined ? (
          <GroupedRow label={w.task(task)} chevron onPress={() => router.push(`/issues/${task}`)} />
        ) : null}
        {card.material ? null : (
          <GroupedRow
            label={w.done}
            toggle={card.done}
            disabled={!changes}
            {...(changes ? { onPress: () => patch({ done: !card.done }) } : {})}
          />
        )}
      </GroupedList>
    </View>
  );
}

/**
 * The card's top, the mockups' compact editor (`cardedit`): its title with the pencil, its kind as the first tag (Reel
 * on the lime), its labels and "+ Etiqueta", its stage's dot and word, then the post's day and the production day in
 * two glass boxes. Each opens the sheet it always opened; whoever can't change the board reads them.
 */
function CardTop({ w, card, plan }: { w: PortalWords; card: PlanCard; plan: PortalPlan }) {
  const { i18n } = useTranslation();
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const dark = scheme === "dark";
  const e = useCardEdits(w, card, plan);
  const kind = typeTag(card.type);
  return (
    <View style={styles.top}>
      <View style={styles.titleRow}>
        <RNText accessibilityRole="header" style={[styles.cardTitle, { color: ink.ink }]}>
          {card.title}
        </RNText>
        {e.changes ? <IconButton icon="pen" small label={w.edit.renameTitle} onPress={e.editTitle} /> : null}
      </View>
      <View style={styles.tagRow}>
        {card.material ? null : (
          <Pressable
            onPress={e.changes ? () => void e.pickType() : undefined}
            disabled={!e.changes}
            accessibilityRole="button"
            accessibilityLabel={`${w.type}: ${w.types[card.type]}`}
            style={[styles.tag, { backgroundColor: kind.fill }]}
          >
            <RNText style={[styles.tagWord, { color: kind.ink }]}>{w.types[card.type]}</RNText>
          </Pressable>
        )}
        {e.labels.map((l) => (
          <View key={l.id} style={[styles.tag, { backgroundColor: LABEL_COLOR[l.color] }]}>
            <RNText style={[styles.tagWord, { color: LABEL_INK[l.color] }]}>{l.name || " "}</RNText>
          </View>
        ))}
        {e.changes ? (
          <Pressable
            onPress={e.openLabels}
            accessibilityRole="button"
            accessibilityLabel={w.labels}
            style={[styles.tag, styles.tagAdd, { borderColor: ink.hair }]}
          >
            <RNText style={[styles.tagWord, { color: ink.ink2 }]}>{`+ ${w.labelOne}`}</RNText>
          </Pressable>
        ) : null}
        {card.material ? null : (
          <Pressable
            onPress={e.teamStage ? () => void e.pickStage() : undefined}
            disabled={!e.teamStage}
            accessibilityRole={e.teamStage ? "button" : "text"}
            accessibilityLabel={`${w.stage}: ${w.columns[card.stage]}`}
            style={styles.stage}
          >
            <View style={[styles.stageDot, { backgroundColor: stageDot(card.stage, dark) }]} />
            <RNText style={[styles.stageWord, { color: ink.ink2 }]}>
              {card.stage === "posted" ? w.status.published : w.columns[card.stage]}
            </RNText>
          </Pressable>
        )}
      </View>
      {card.material ? null : (
        <View style={styles.boxes}>
          <DateBox
            label={w.boxPost}
            value={card.postOn ? boxDay(i18n.language, card.postOn) : w.noDate}
            {...(e.datesEditable ? { onPress: e.editPostDate } : {})}
          />
          <DateBox
            label={w.boxProduce}
            value={card.produceOn ? boxDay(i18n.language, card.produceOn) : w.noDate}
            {...(e.changes ? { onPress: e.editProduce } : {})}
          />
        </View>
      )}
    </View>
  );
}

/** One of the card's two days (the mockups' `.dbox`): its label small over its value, in clear glass. */
function DateBox({ label, value, onPress }: { label: string; value: string; onPress?: () => void }) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : "text"}
      accessibilityLabel={`${label}: ${value}`}
      style={({ pressed }) => [styles.boxPress, pressed ? styles.pressed : null]}
    >
      <GlassCard kind="clear" radius={16} style={styles.box}>
        <RNText style={[styles.boxLabel, { color: ink.label }]}>{label.toLocaleUpperCase()}</RNText>
        <RNText numberOfLines={1} style={[styles.boxValue, { color: ink.ink }]}>
          {value}
        </RNText>
      </GlassCard>
    </Pressable>
  );
}

/** "…" in the bar: the card's link to share (it opens this very card on the web), and its deletion. */
function CardMenu({ w, card }: { w: PortalWords; card: PlanCard }) {
  const orgId = useOrgId();
  const toast = useToast();
  const failed = usePortalFailed();
  const remove = useDeletePortalCard(orgId);
  const { changes } = usePortalRights();
  const copy = () =>
    void Clipboard.setStringAsync(portalCardAddress(serverUrl(), orgId, card.client, card.id)).then(() =>
      toast({ title: w.edit.linkCopied, icon: "link" }),
    );
  const askDelete = () =>
    Alert.alert(w.edit.deleteTitle, w.edit.deleteText(card.title), [
      { text: w.cancel, style: "cancel" },
      {
        text: w.edit.delete,
        style: "destructive",
        onPress: () =>
          remove.mutate(card.id, {
            onSuccess: () => {
              toast({ title: w.edit.deleted(card.title), icon: "trash" });
              router.back();
            },
            onError: failed,
          }),
      },
    ]);
  return (
    <IconButton
      icon="more"
      label={w.edit.more}
      onPress={() =>
        showActionSheet(w.cardActions(card.title), [
          { label: w.edit.copyLink, onPress: copy },
          ...(changes ? [{ label: w.edit.deleteCard, destructive: true, onPress: askDelete }] : []),
        ])
      }
    />
  );
}

/**
 * What a card not sent yet can do: go up for approval with its files, title and caption, never a date (asked first; why it
 * can't, when its files don't make a post), and move between To do and In production. The send is followed to its
 * end on this screen: what the post still lacks, or the portal's own words when it refuses.
 */
function Actions({ w, card }: { w: PortalWords; card: PlanCard }) {
  const orgId = useOrgId();
  const failed = usePortalFailed();
  const { changes } = usePortalRights();
  const move = useMovePortalCardState(orgId, card.client);
  const [jobId, setJobId] = useState<string | null>(null);
  const send = useSendCard(card, (started) => setJobId(started.id));
  const job = usePortalJob(orgId, jobId).data;
  const link = portalLink(card.link);
  const inApproval = inPortalApproval(card);
  if (inApproval && job?.state !== "done" && job?.state !== "sending") {
    return (
      <View style={styles.actions}>
        <InPortalApprovalBadge size="md" wide />
        {link ? <Button variant="secondary" wide label={w.openAtPortal} onPress={() => openLink(link)} /> : null}
      </View>
    );
  }
  if (!changes || card.material) {
    return link ? <Button variant="secondary" wide label={w.openAtPortal} onPress={() => openLink(link)} /> : null;
  }
  const problem = sendProblemOf(card);
  const problemText =
    problem === "tooMany" ? w.sendProblem.tooMany(PORTAL_SEND_FILES) : problem ? w.sendProblem[problem] : null;
  const team = card.stage === "todo" || card.stage === "doing";
  // What the card holds before it goes up (docs/adr/doug-0162): green once everything is there.
  const readiness = readinessOf(card);
  return (
    <View style={styles.actions}>
      {job ? <SendState w={w} job={job} client={card.client} /> : null}
      {job?.state === "sending" || job?.state === "done" ? null : (
        <>
          {readiness.eligible ? (
            <View style={styles.sentBox} accessibilityLabel={w.readiness.title}>
              <Text variant="footnote" tone="muted">
                {readiness.ready ? w.readiness.ready : w.readiness.pending}
              </Text>
              <View style={styles.chips}>
                {readiness.items.map((item) => (
                  <Chip
                    key={item.key}
                    icon={item.done ? "check" : undefined}
                    tone={item.done || item.status === "missing" ? "neutral" : "wait"}
                    label={w.readiness[item.key]}
                    trailing={
                      item.status === "in_review"
                        ? w.readiness.inReview
                        : item.status === "changes"
                          ? w.readiness.changes
                          : undefined
                    }
                  />
                ))}
              </View>
            </View>
          ) : null}
          {problemText ? (
            <Text variant="footnote" tone="muted">
              {problemText}
            </Text>
          ) : null}
          <Button
            variant={readiness.ready ? "primary" : "secondary"}
            wide
            label={w.sendToClient}
            onPress={send.confirm}
            disabled={problem !== null}
            loading={send.pending}
          />
        </>
      )}
      {team && !card.done && !card.item ? (
        <Button
          variant="secondary"
          wide
          label={w.moveTo(w.columns[otherTeamColumn(card.state)])}
          onPress={() => move.mutate({ cardId: card.id, state: otherTeamColumn(card.state) }, { onError: failed })}
          loading={move.isPending}
        />
      ) : null}
    </View>
  );
}

/**
 * "Pedir ao Doug" on a card, as on the web (ADR 9001, addendum 2026-12-10): the request goes to the card's thread in
 * its client's group, made on first use, with the agent already named in its field, so the group keeps every request
 * and what was done. A client with no group the person reads asks in the agent's DM, as before.
 */
function AskAboutCard({ card }: { card: PlanCard }) {
  const { t } = useTranslation();
  const org = useOrg();
  const orgId = useOrgId();
  const agent = rightHandOf(useDirectory().agents);
  const open = usePortalCardThread(orgId);
  const openDm = useOpenDm();
  const failed = usePortalFailed();
  if (!agent || !mayAsk(org.org, agent)) return null;
  const toDm = () =>
    openDm(
      { agentId: agent.id },
      {
        compose: true,
        join: true,
        text: t("portal.detail.askDraft", { title: card.title, client: portalClientName(card.client), id: card.id }),
      },
    );
  return (
    <Button
      variant="secondary"
      wide
      label={t("portal.detail.ask", { name: agent.name })}
      loading={open.isPending}
      onPress={() =>
        open.mutate(card.id, {
          onSuccess: (thread) => {
            if (!thread) return void toDm();
            requestComposerText(thread.channelId, `@${agent.handle} `, { join: true });
            router.push(chatHref(thread.channelId, thread.rootId));
          },
          onError: failed,
        })
      }
    />
  );
}

/** How the send is going: going up (a video takes minutes), done with what it still lacks, or why it failed. */
function SendState({
  w,
  job,
  client,
}: {
  w: PortalWords;
  job: NonNullable<ReturnType<typeof usePortalJob>["data"]>;
  client: string;
}) {
  const c = useColors();
  if (job.state === "sending") {
    return (
      <View style={styles.sending}>
        <ActivityIndicator color={c.muted} />
        <View style={styles.grow}>
          <Text variant="subhead">{w.sending(portalClientName(client))}</Text>
          <Text variant="footnote" tone="muted">
            {w.sendingVideo}
          </Text>
        </View>
      </View>
    );
  }
  if (job.state === "failed") {
    return (
      <Text variant="subhead" tone="danger">
        {job.error ?? w.sendFailed}
      </Text>
    );
  }
  return (
    <View style={styles.sentBox}>
      <Text variant="subhead">{w.sent}</Text>
      <InPortalApprovalBadge size="md" wide />
      {job.missing.length > 0 ? (
        <View style={styles.chips}>
          <Text variant="footnote" tone="muted">
            {w.stillMissing}
          </Text>
          {job.missing.map((m) => (
            <Chip key={m} icon="flag" label={w.missing[m]} />
          ))}
        </View>
      ) : null}
      {portalLink(job.link) ? (
        <Button variant="secondary" wide label={w.openAtPortal} onPress={() => openLink(job.link ?? "")} />
      ) : null}
    </View>
  );
}

/**
 * The caption the post goes with, written here as on the web's card: a press opens it in a field, Salvar keeps it.
 * A material card (no post of its own) only shows a caption it already has; whoever can't change the board reads it.
 */
function Words({ w, card }: { w: PortalWords; card: PlanCard }) {
  const c = useColors();
  const descGlass = glassLook(useTheme().scheme, "clear");
  const toast = useToast();
  const field = useFieldText("body");
  const { patch, pending } = useCardPatch(card.id);
  const { changes } = usePortalRights();
  const [draft, setDraft] = useState<string | null>(null);
  const edits = changes && !card.material;
  if (!card.caption && !edits) return null;
  const done = () =>
    patch({ caption: (draft ?? "").trim() }, () => {
      successHaptic();
      setDraft(null);
      toast({ title: w.edit.captionSaved, icon: "check" });
    });
  return (
    <View style={styles.say}>
      <GroupedHeader>{w.caption}</GroupedHeader>
      {draft !== null ? (
        <>
          <LimeInput
            value={draft}
            onChangeText={setDraft}
            placeholder={w.edit.captionPlaceholder}
            placeholderTextColor={c.faint}
            accessibilityLabel={w.caption}
            autoFocus
            multiline
            maxLength={5000}
            style={[styles.field, styles.described, field, { color: c.ink, backgroundColor: c.raised }]}
          />
          <View style={styles.formActs}>
            <View style={styles.grow}>
              <Button variant="primary" wide label={w.save} onPress={done} loading={pending} />
            </View>
            <View style={styles.grow}>
              <Button variant="secondary" wide label={w.cancel} onPress={() => setDraft(null)} />
            </View>
          </View>
        </>
      ) : (
        <Pressable
          onPress={edits ? () => setDraft(card.caption) : undefined}
          disabled={!edits}
          accessibilityRole={edits ? "button" : "text"}
          accessibilityLabel={card.caption || w.edit.captionPlaceholder}
          // At rest, the text in clear glass (the mockups' `.ed`); a tap writes in it in place.
          style={({ pressed }) => [
            styles.descBox,
            descGlass.rim,
            { borderWidth: descGlass.rimWidth, backgroundColor: descGlass.fill[1] },
            pressed ? styles.pressed : null,
          ]}
        >
          <Text variant="body" tone={card.caption ? "ink" : "muted"}>
            {card.caption || w.edit.captionPlaceholder}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

/**
 * The card's description, right under its files, as Trello's card has it: what it says (its formatting's marks shown
 * as written), and a press to edit it in place, Salvar or Cancelar under the field. Empty, whoever may change the
 * board sees "Adicione uma descrição mais detalhada…", which opens the field. Comments are their own part below.
 */
function Description({ w, card }: { w: PortalWords; card: PlanCard }) {
  const c = useColors();
  const dark = useTheme().scheme === "dark";
  const orgId = useOrgId();
  const failed = usePortalFailed();
  const field = useFieldText("subhead");
  const save = useSavePortalCard(orgId);
  const { changes } = usePortalRights();
  const [draft, setDraft] = useState<string | null>(null);
  const descGlass = glassLook(dark ? "dark" : "light", "clear");
  const text = portalArticle(card.description);
  if (!text && !changes) return null;
  const done = () =>
    save.mutate(
      { cardId: card.id, description: draft ?? "" },
      {
        onSuccess: () => {
          successHaptic();
          setDraft(null);
        },
        onError: failed,
      },
    );
  return (
    <View style={styles.say}>
      {/* The small label over it (`.lbl`), as the days' boxes say theirs. */}
      <RNText accessibilityRole="header" style={[styles.lbl, { color: glassInk(dark ? "dark" : "light").ink3 }]}>
        {w.description.toLocaleUpperCase()}
      </RNText>
      {draft !== null ? (
        <>
          <LimeInput
            value={draft}
            onChangeText={setDraft}
            placeholder={w.addDescription}
            placeholderTextColor={c.faint}
            accessibilityLabel={w.description}
            autoFocus
            multiline
            maxLength={20000}
            // The redesign's field in place (`.ed`): the lime rim while it is written in, Cancelar and Salvar small
            // at its end (docs/adr/doug-0057-redesign-vidro-celular.md).
            style={[
              styles.field,
              styles.described,
              styles.editing,
              field,
              styles.editText,
              {
                color: c.ink,
                backgroundColor: dark ? "rgba(0, 0, 0, 0.35)" : "#FFFFFF",
                borderColor: dark ? "#D97706" : "#B45309",
                boxShadow: dark ? EDIT_GLOW_DARK : EDIT_GLOW_LIGHT,
              },
            ]}
          />
          <View style={styles.editActs}>
            <EditPill label={w.cancel} onPress={() => setDraft(null)} />
            <EditPill label={w.save} onPress={done} primary busy={save.isPending} />
          </View>
        </>
      ) : (
        <Pressable
          onPress={changes ? () => setDraft(card.description) : undefined}
          disabled={!changes}
          accessibilityRole={changes ? "button" : "text"}
          accessibilityLabel={text || w.addDescription}
          {...(changes ? { accessibilityHint: w.editDescription } : {})}
          style={({ pressed }) => [
            styles.descBox,
            descGlass.rim,
            { borderWidth: descGlass.rimWidth, backgroundColor: descGlass.fill[1] },
            pressed ? styles.pressed : null,
          ]}
        >
          <Text variant="subhead" tone={text ? "ink" : "muted"}>
            {text ? <Linked text={text} variant="subhead" /> : w.addDescription}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

/**
 * The checklist, as the web's: ticked in place, an item taken off with its ×, a new one added at its foot (return or
 * the button). Whoever can't change the board only reads it.
 */
function Checklist({ w, card }: { w: PortalWords; card: PlanCard }) {
  const c = useColors();
  const ink = glassInk(useTheme().scheme);
  const field = useFieldText("body");
  const { patch } = useCardPatch(card.id);
  const { changes } = usePortalRights();
  const [text, setText] = useState("");
  const checks = portalChecks(card);
  if (!checks && !changes) return null;
  const tick = (id: string) =>
    patch({ checklist: card.checklist.map((x) => (x.id === id ? { ...x, done: !x.done } : x)) });
  const add = () => {
    const words = text.trim();
    if (!words) return;
    patch({ checklist: [...card.checklist, { id: newCheckId(), text: words, done: false }] });
    setText("");
  };
  return (
    <View style={styles.say}>
      {card.checklist.length > 0 || changes ? (
        // The mock's `.cl2`: "Checklist" and its count over a lime bar, then each item compact, its box lime and its
        // words struck through once done.
        <GlassCard radius={18} style={styles.checkCard}>
          <View style={styles.checkHead}>
            <RNText accessibilityRole="header" style={[styles.checkTitle, { color: ink.ink }]}>
              {w.checklist}
            </RNText>
            {checks ? (
              <RNText style={[styles.checkCount, { color: ink.ink3 }]}>{w.checks(checks.done, checks.total)}</RNText>
            ) : null}
          </View>
          {checks ? (
            <View style={[styles.checkBar, { backgroundColor: ink.hair }]}>
              <LinearGradient
                colors={["#FBBF24", "#D97706"]}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 0 }}
                style={[styles.checkBarOn, { width: `${Math.round((checks.done / checks.total) * 100)}%` }]}
              />
            </View>
          ) : null}
          {card.checklist.map((x) => (
            <CheckRow
              key={x.id}
              text={x.text}
              done={x.done}
              {...(changes
                ? {
                    onPress: () => tick(x.id),
                    onRemove: () => patch({ checklist: card.checklist.filter((y) => y.id !== x.id) }),
                    removeLabel: w.edit.removeCheck(x.text),
                  }
                : {})}
            />
          ))}
        </GlassCard>
      ) : null}
      {changes ? (
        <View style={styles.addRow}>
          <LimeInput
            value={text}
            onChangeText={setText}
            placeholder={w.edit.addCheck}
            placeholderTextColor={c.faint}
            accessibilityLabel={w.edit.addCheck}
            maxLength={300}
            returnKeyType="done"
            submitBehavior="submit"
            onSubmitEditing={add}
            style={[styles.addField, field, { color: c.ink, backgroundColor: c.raised }]}
          />
          <IconButton icon="plus" label={w.edit.addCheck} onPress={add} disabled={!text.trim()} />
        </View>
      ) : null}
    </View>
  );
}

/** One checklist item (the mock's `.chk`): an 18 box, lime with its check once done, the words struck through then. */
function CheckRow({
  text,
  done,
  onPress,
  onRemove,
  removeLabel,
}: {
  text: string;
  done: boolean;
  onPress?: () => void;
  onRemove?: () => void;
  removeLabel?: string;
}) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  return (
    <View style={styles.checkRow}>
      <Pressable
        onPress={onPress}
        disabled={!onPress}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: done, disabled: !onPress }}
        accessibilityLabel={text}
        hitSlop={{ top: 6, bottom: 6 }}
        style={({ pressed }) => [styles.checkTap, pressed ? styles.pressed : null]}
      >
        {done ? (
          <LinearGradient
            colors={["#FBBF24", "#D97706"]}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.checkBox}
          >
            <Icon name="check" size={12} color="#0A0A0A" />
          </LinearGradient>
        ) : (
          <View
            style={[
              styles.checkBox,
              {
                borderWidth: 1.5,
                borderColor: scheme === "dark" ? "rgba(255, 255, 255, 0.2)" : "rgba(13, 14, 12, 0.25)",
              },
            ]}
          />
        )}
        <RNText
          style={[
            styles.checkText,
            done ? { color: ink.ink3, textDecorationLine: "line-through" } : { color: ink.ink },
          ]}
        >
          {text}
        </RNText>
      </Pressable>
      {onRemove ? (
        <Pressable
          onPress={onRemove}
          accessibilityRole="button"
          accessibilityLabel={removeLabel}
          hitSlop={12}
          style={({ pressed }) => [styles.checkRemove, pressed ? styles.pressed : null]}
        >
          <Icon name="x" size={13} color={ink.ink3} />
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * Cancelar and Salvar at the end of a field written in place (the mock's `.edh`): 12 bold in a 26 pill, the plain one
 * a faint plate, the one that saves on the lime; each keeps a 44 target by its slop.
 */
function EditPill({
  label,
  onPress,
  primary = false,
  busy = false,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
  busy?: boolean;
}) {
  const { scheme } = useTheme();
  const ink = glassInk(scheme);
  const dark = scheme === "dark";
  return (
    <Pressable
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy, disabled: busy }}
      hitSlop={{ top: 9, bottom: 9, left: 4, right: 4 }}
      style={({ pressed }) => [pressed || busy ? styles.pressed : null]}
    >
      {primary ? (
        <LinearGradient
          colors={dark ? ["#FBBF24", "#D97706"] : ["rgba(251, 191, 36, 0.62)", "rgba(217, 119, 6, 0.32)"]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={[styles.pill, dark ? null : styles.pillLightRim]}
        >
          <RNText style={[styles.pillWord, { color: dark ? "#0A0A0A" : "#92400e" }]}>{label}</RNText>
        </LinearGradient>
      ) : (
        <View
          style={[
            styles.pill,
            { backgroundColor: dark ? "rgba(255, 255, 255, 0.08)" : "rgba(255, 255, 255, 0.7)" },
            dark ? null : styles.pillLightRim,
          ]}
        >
          <RNText style={[styles.pillWord, { color: ink.ink2 }]}>{label}</RNText>
        </View>
      )}
    </Pressable>
  );
}

/** A checklist item's id, as the web makes them (twelve characters). */
const newCheckId = () =>
  Array.from({ length: 12 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[Math.floor(Math.random() * 36)]).join("");

/**
 * The card's files, as the web's attachments: in their order (the first picture or video is the cover), each moved up
 * or down or taken off; new ones from the phone's photos or files, uploaded into the Drive with their progress.
 */
function Files({ w, card }: { w: PortalWords; card: PlanCard }) {
  const { patch } = useCardPatch(card.id);
  const { changes } = usePortalRights();
  const add = useAddCardFiles(card);
  if (!changes) return null;
  const move = (i: number, by: -1 | 1) => {
    const next = [...card.files];
    const [file] = next.splice(i, 1);
    if (!file) return;
    next.splice(i + by, 0, file);
    patch({ files: next });
  };
  const last = card.files.length - 1;
  return (
    <View style={styles.say}>
      <GroupedHeader>{w.files}</GroupedHeader>
      {card.files.length > 0 ? (
        <GroupedList>
          {card.files.map((f, i) => {
            const kind = fileKind(f);
            return (
              <GroupedRow
                key={f.id}
                label={f.name}
                icon={kind === "image" ? "image" : kind === "video" ? "play" : "file"}
                onPress={() => router.push(`/file/${f.id}`)}
                buttons={[
                  ...(i > 0 ? [{ icon: "up" as const, label: w.edit.moveUp, onPress: () => move(i, -1) }] : []),
                  ...(i < last ? [{ icon: "down" as const, label: w.edit.moveDown, onPress: () => move(i, 1) }] : []),
                ]}
                remove={{
                  label: w.edit.removeFile(f.name),
                  onPress: () => patch({ files: card.files.filter((x) => x.id !== f.id) }),
                }}
              />
            );
          })}
        </GroupedList>
      ) : null}
      {add.progress ? (
        <View style={styles.sending}>
          <ActivityIndicator />
          <Text variant="subhead" tone="muted">
            {w.edit.uploading(add.progress.at, add.progress.total, add.progress.pct)}
          </Text>
        </View>
      ) : (
        <View style={styles.formActs}>
          <View style={styles.grow}>
            <Button variant="secondary" wide icon="photos" label={w.edit.addPhotos} onPress={add.photos} />
          </View>
          <View style={styles.grow}>
            <Button variant="secondary" wide icon="file" label={w.edit.addFile} onPress={add.files} />
          </View>
        </View>
      )}
      <Text variant="footnote" tone="muted">
        {w.edit.filesHint}
      </Text>
    </View>
  );
}

/**
 * What was said about the card, newest first, under a field to say more. Whoever wrote it is found among the people
 * and agents; a comment brought from another board says its writer's name as it was there. A comment is plain words,
 * its web addresses pressable (opened in the in-app browser), nothing else read as markup. One's own is deleted with its ×, and any by who may change the board.
 */
function Comments({ w, card }: { w: PortalWords; card: PlanCard }) {
  const c = useColors();
  const orgId = useOrgId();
  const when = useWhen();
  const dir = useDirectory();
  const failed = usePortalFailed();
  const field = useFieldText("body");
  const meId = useMeId();
  const { add, remove } = usePortalComments(orgId);
  const { changes, comments: mayPost } = usePortalRights();
  const [text, setText] = useState("");
  const author = (x: PortalComment) => {
    if (x.by.startsWith("agent:")) {
      const id = x.by.slice(6);
      return { who: { type: "agent", id }, name: dir.anyAgent(id)?.name ?? w.someone };
    }
    const member = dir.memberById.get(x.by);
    return {
      who: member ? { type: "user", id: x.by } : null,
      name: member?.name ?? portalWriterName(x.by) ?? w.someone,
    };
  };
  const say = () => {
    const words = text.trim();
    if (!words) return;
    add.mutate(
      { cardId: card.id, text: words },
      {
        onSuccess: () => {
          successHaptic();
          setText("");
        },
        onError: failed,
      },
    );
  };
  const list = commentsNewestFirst(card.comments);
  return (
    <View style={styles.comments}>
      <GroupedHeader>{w.comments}</GroupedHeader>
      {mayPost ? (
        <View style={styles.say}>
          <LimeInput
            value={text}
            onChangeText={setText}
            placeholder={w.writeComment}
            placeholderTextColor={c.faint}
            accessibilityLabel={w.writeComment}
            multiline
            maxLength={5000}
            style={[styles.field, field, { color: c.ink, backgroundColor: c.raised }]}
          />
          <Button
            variant="secondary"
            wide
            label={w.comment}
            onPress={say}
            disabled={!text.trim()}
            loading={add.isPending}
          />
        </View>
      ) : null}
      {list.length === 0 ? (
        <Text variant="footnote" tone="muted" style={styles.pad}>
          {w.noComments}
        </Text>
      ) : (
        <GroupedList>
          {list.map((x) => {
            const a = author(x);
            const mine = x.by === meId;
            return (
              <GroupedRow
                key={x.id}
                label={a.name}
                value={when.short(new Date(x.at).toISOString())}
                below={
                  <Text variant="subhead" tone="ink2" style={styles.commentText}>
                    <Linked text={x.text} />
                  </Text>
                }
                leading={<Face who={a.who} size={32} live={false} />}
                {...(mine || changes
                  ? {
                      remove: {
                        label: w.deleteComment,
                        onPress: () => remove.mutate({ cardId: card.id, commentId: x.id }, { onError: failed }),
                      },
                    }
                  : {})}
              />
            );
          })}
        </GroupedList>
      )}
    </View>
  );
}

/**
 * Plain words with their web addresses pressable, inside the caller's `Text` (`portalTextParts`, as the web's): a known
 * service's address as its pill, any other in the house link style (the ink, semibold, a quiet underline).
 */
function Linked({ text, variant = "subhead" }: { text: string; variant?: "subhead" | "body" }) {
  const c = useColors();
  return portalTextParts(text).map((part, i) => {
    if (!part.href) return part.text;
    const href = part.href;
    const pill = linkPill(href);
    // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text, in its order
    if (pill) return <LinkPillText key={i} href={href} pill={pill} />;
    return (
      <Text
        // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one text, in its order
        key={i}
        variant={variant}
        tone="ink"
        accessibilityRole="link"
        style={[styles.link, { textDecorationColor: c.line2 }]}
        onPress={() => openLink(href)}
      >
        {part.text}
      </Text>
    );
  });
}

/** The field being written in (`.ed`): a lime glow on the dark stage, a lime halo on the light one. */
const EDIT_GLOW_DARK = "0px 0px 14px -4px rgba(217, 119, 6, 0.6)";
const EDIT_GLOW_LIGHT = "0px 0px 0px 4px rgba(217, 119, 6, 0.2)";

const styles = StyleSheet.create({
  // The mockups' card editor (`cardedit`): the small tracked line in the bar, the title in Space Grotesk 700, the tags in a
  // row, the two days side by side in clear glass.
  eyebrow: { fontFamily: DB_FONTES.texto500, fontSize: 11, lineHeight: 14, letterSpacing: 1.5 },
  top: { gap: 12 },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  cardTitle: { flex: 1, fontFamily: DB_FONTES.titulo800, fontSize: 22, lineHeight: 28, letterSpacing: -0.5 },
  tagRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 },
  tag: { minHeight: 22, borderRadius: 6, paddingHorizontal: 7, justifyContent: "center" },
  tagAdd: { borderWidth: 1, backgroundColor: "transparent" },
  tagWord: { fontFamily: DB_FONTES.texto700, fontSize: 10.5, lineHeight: 14 },
  stage: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: 22, paddingHorizontal: 2 },
  stageDot: { width: 7, height: 7, borderRadius: 4 },
  stageWord: { fontFamily: DB_FONTES.texto600, fontSize: 11.5, lineHeight: 15 },
  boxes: { flexDirection: "row", gap: 10 },
  boxPress: { flex: 1 },
  box: { paddingHorizontal: 13, paddingVertical: 10, gap: 3 },
  boxLabel: { fontFamily: DB_FONTES.texto500, fontSize: 10, lineHeight: 13, letterSpacing: 1.2 },
  boxValue: { fontFamily: DB_FONTES.texto600, fontSize: 14, lineHeight: 19 },
  // The lime rim is the field's only ring: no focus outline of its own (the web's would draw over it).
  editing: {
    borderWidth: 1.5,
    borderColor: "#D97706",
    outlineWidth: 0,
    ...(Platform.OS === "web" ? ({ outlineStyle: "none" } as object) : null),
  },
  editActs: { flexDirection: "row", justifyContent: "flex-end", gap: 6, marginTop: 6 },
  // The mock's `.ed` words: 14 on 21 while written in.
  editText: { fontSize: 14, lineHeight: 21 },
  pill: { height: 26, borderRadius: 13, paddingHorizontal: 11, alignItems: "center", justifyContent: "center" },
  pillLightRim: { borderWidth: 1, borderColor: "rgba(255, 255, 255, 0.9)" },
  pillWord: { fontFamily: DB_FONTES.texto700, fontSize: 12, lineHeight: 16 },
  // The checklist (`.cl2`, `.chk`): a glass card, its head and bar, compact rows.
  checkCard: { paddingHorizontal: 14, paddingTop: 12, paddingBottom: 6 },
  checkHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  checkTitle: { fontFamily: DB_FONTES.texto600, fontSize: 14, lineHeight: 19 },
  checkCount: { marginLeft: "auto", fontFamily: DB_FONTES.texto400, fontSize: 12, lineHeight: 16 },
  checkBar: { height: 4, borderRadius: 2, marginTop: 8, marginBottom: 4, overflow: "hidden" },
  checkBarOn: { height: 4, borderRadius: 2 },
  checkRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  checkTap: { flex: 1, flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 7 },
  checkBox: { width: 18, height: 18, borderRadius: 6, alignItems: "center", justifyContent: "center" },
  checkText: { flex: 1, fontFamily: DB_FONTES.texto400, fontSize: 13.5, lineHeight: 18 },
  checkRemove: { width: 22, height: 22, alignItems: "center", justifyContent: "center" },
  fill: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32 },
  centerText: { textAlign: "center" },
  page: { gap: 16 },
  pad: { paddingHorizontal: 16 },
  parts: { gap: 24 },
  chips: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 6 },
  actions: { gap: 8 },
  sending: { flexDirection: "row", alignItems: "center", gap: 12 },
  sentBox: { gap: 8 },
  grow: { flex: 1, minWidth: 0 },
  comments: { gap: 8 },
  say: { gap: 6 },
  editorHead: { gap: 12 },
  lbl: { fontFamily: DB_FONTES.texto500, fontSize: 10.5, lineHeight: 14, letterSpacing: 1.5 },
  field: { minHeight: 64, maxHeight: 160, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  // The words stay where they were read (`descBox`'s insets) when the press opens them to edit.
  described: { minHeight: 64, maxHeight: 320, textAlignVertical: "top", paddingHorizontal: 12, paddingVertical: 10 },
  descBox: { borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, minHeight: 48 },
  formActs: { flexDirection: "row", gap: 8 },
  pressed: { opacity: 0.7 },
  count: { paddingTop: 20, paddingBottom: 8, paddingRight: 0 },
  commentText: { marginTop: 2 },
  link: { fontWeight: "600", textDecorationLine: "underline" },
  labelChips: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 6 },
  labelChip: { borderRadius: 6, paddingHorizontal: 8, minHeight: 22, justifyContent: "center", maxWidth: 220 },
  labelText: { color: "#ffffff", fontWeight: "600" },
  addRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  addField: { flex: 1, minHeight: 44, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
});
