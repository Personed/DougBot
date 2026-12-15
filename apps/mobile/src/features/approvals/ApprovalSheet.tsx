import { ApiError, type Approval, useApproval, useChannels, useDecideApproval } from "@talos/client";
import { editableOf } from "@talos/client/lib/approval-draft";
import { aheadPhase } from "@talos/client/lib/approval-kind";
import { approvalLeadRest } from "@talos/client/lib/approval-lead";
import { aheadEndLine, alwaysRoutineName, approvalReason, approvalWaitsFor } from "@talos/client/lib/approval-words";
import { nextLabel } from "@talos/client/lib/format";
import { LinearGradient } from "expo-linear-gradient";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import {
  Button,
  GroupedHeader,
  GroupedList,
  GroupedRow,
  IconButton,
  LineIcon,
  Locked,
  SheetScreen,
  SlideButton,
  Text,
  useToast,
} from "@/ui";
import { router } from "@/ui/navigation";
import { MessageText } from "../chat/MessageText";
import { withOpacity } from "../chat/turn";
import { AgentFace } from "../shared/Face";
import { useColors, useDirectory, useNow, useOrgId } from "../shared/hooks";
import { genderOf } from "../shared/logic";
import { successHaptic } from "../shared/parts";
import { RetryLine } from "../shared/TeamSkyEmpty";
import { TextArea } from "../shared/TextArea";
import { ApprovalDraftPreview, useMobileDraftButton } from "./ApprovalDraftSheet";
import {
  approvalAction,
  approvalRisk,
  approvalSaid,
  approvalWrites,
  approveAlwaysHint,
  approveAlwaysLabel,
  approveAlwaysOffered,
  approveAlwaysToast,
} from "./logic";
import {
  ApprovalAheadLine,
  ApprovalEmailLetter,
  ApprovalMark,
  ApprovalWarningLine,
  approvalHeadline,
  useApprovalWhere,
  useCancelAhead,
} from "./parts";
import { useWhenAsks } from "./when-asks";

/**
 * A request, from anywhere (deep link `approval/<id>`), as the system's sheets read (ADR 0273): its title ("Pedido")
 * and ×; then who asks (the agent's face, its name, the channel), the action as the heading, the service's mark and
 * where it acts, its one warning and the agent's why, whole; then what will change (an email as it goes, else the text
 * it writes cut at about twelve lines with "See the whole text ›" pushing it whole), "Always approve" and "Ask before
 * acting" for next time where offered, and "Request details ›" pushing the values, origin and until when it holds.
 * Nothing counts down here. Two buttons side by side: Refuse and Approve (held, for high risk).
 */
export function ApprovalSheet({
  id,
  refuse: startRefusing = false,
  onClose,
}: {
  id: string;
  refuse?: boolean;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const orgId = useOrgId();
  const dir = useDirectory();
  const c = useColors();
  const now = useNow();
  const toast = useToast();
  const approval = useApproval(orgId, id);
  const channels = useChannels(orgId);
  const decide = useDecideApproval(orgId);
  const cancelAhead = useCancelAhead();
  const [refusing, setRefusing] = useState(startRefusing);
  const [reason, setReason] = useState("");
  const [always, setAlways] = useState(false);
  const a = approval.data;
  const draft = useMobileDraftButton(a ?? { id, tool: "", email: null });
  const when = useWhenAsks(a);
  const agent = a ? dir.agentById.get(a.agentId) : undefined;
  const name = agent?.name ?? "";
  const g = genderOf(name);
  const channel = a ? channels.data?.find((x) => x.id === a.channelId) : undefined;
  const runAt = a?.runAt ? nextLabel(i18n.language, a.runAt) : null;

  /** `withAlways`: "Aprovar sempre", this one and the agent's next ones of its kind. */
  const done = (decision: "approve" | "refuse", withAlways = false) => {
    if (!a) return;
    decide.mutate(
      {
        id: a.id,
        decision,
        ...(withAlways ? { always: true } : {}),
        ...(decision === "refuse" && reason.trim() ? { reason: reason.trim() } : {}),
      },
      {
        onSuccess: () => {
          successHaptic();
          toast({
            ...(withAlways
              ? approveAlwaysToast(t, name, alwaysRoutineName(t, a))
              : {
                  title: decision === "approve" ? t("mobile.approval.approved") : t("mobile.approval.refused"),
                  subtitle:
                    decision === "approve"
                      ? runAt
                        ? t("mobile.approval.approvedAhead", { when: runAt })
                        : t(`mobile.approval.approvedSub${g}`, { name })
                      : t(`mobile.approval.refusedSub${g}`, { name }),
                }),
            agentId: a.agentId,
          });
          onClose();
        },
        onError: () => toast({ title: t("mobile.app.failed"), icon: "x" }),
      },
    );
  };

  const head = (
    <View style={styles.bar}>
      <Text variant="body" style={styles.semibold}>
        {t("mobile.approval.sheet.title")}
      </Text>
      <View style={styles.barEnd}>
        <IconButton icon="x" plate label={t("mobile.common.close")} onPress={onClose} />
      </View>
    </View>
  );

  let body: ReactNode;
  if (!a) {
    const missing = approval.error instanceof ApiError && approval.error.status === 404;
    body = approval.isError ? (
      missing ? (
        <Text tone="muted">{t("mobile.approval.notFound")}</Text>
      ) : (
        <RetryLine onRetry={() => void approval.refetch()} />
      )
    ) : (
      <ActivityIndicator color={c.muted} />
    );
  } else {
    const pending = a.status === "pending" && new Date(a.expiresAt).getTime() > now;
    const high = approvalRisk(a) === "high";
    const ownerId = a.ownerUserId ?? agent?.ownerUserId ?? null;
    const owner = approvalWaitsFor(a, ownerId ? dir.memberById.get(ownerId)?.name : undefined);
    const top = <RequestTop approval={a} name={name} channel={channel?.name} brief={refusing} />;
    body = refusing ? (
      <>
        {top}
        <Text variant="small" tone="muted">
          {t("mobile.approval.refuseTitle")}
        </Text>
        <Locked when={decide.isPending}>
          <TextArea
            value={reason}
            onChangeText={setReason}
            placeholder={t(`mobile.approval.whyPlaceholder${g}`, { name })}
            accessibilityLabel={t(`mobile.approval.whyPlaceholder${g}`, { name })}
            autoFocus
          />
        </Locked>
        <View style={styles.pair}>
          <View style={styles.half}>
            <Button
              variant="secondary"
              wide
              label={t("mobile.common.back")}
              disabled={decide.isPending}
              onPress={() => setRefusing(false)}
            />
          </View>
          <View style={styles.half}>
            <Button
              variant="primary"
              wide
              label={t("mobile.approval.refuse")}
              loading={decide.isPending}
              onPress={() => done("refuse")}
            />
          </View>
        </View>
      </>
    ) : (
      <>
        {top}
        {pending && a.canDecide && editableOf(a) ? (
          <ApprovalDraftPreview
            approval={a}
            read={a.email ? <ApprovalEmailLetter email={a.email} full /> : <RequestText approval={a} />}
            disabled={decide.isPending}
          />
        ) : a.email ? (
          <ApprovalEmailLetter email={a.email} full />
        ) : (
          <RequestText approval={a} />
        )}
        {pending && a.canDecide && (approveAlwaysOffered(a) || when.shown) ? (
          <View>
            <GroupedHeader>{t("mobile.approval.sheet.nextTime")}</GroupedHeader>
            <GroupedList>
              {/* What it covers behind its ⓘ: the sheet ends on its buttons, not on a paragraph. */}
              {approveAlwaysOffered(a) ? (
                <GroupedRow
                  label={approveAlwaysLabel(t, a)}
                  labelLines={2}
                  toggle={always}
                  disabled={decide.isPending}
                  onPress={() => setAlways((on) => !on)}
                  hint={{
                    name: t("common.about", { label: approveAlwaysLabel(t, a) }),
                    text: approveAlwaysHint(t, a, name || t("channel.unknownAgent")),
                  }}
                />
              ) : null}
              {when.shown ? (
                <GroupedRow
                  label={t("approvalsLevel.whenAsks")}
                  labelLines={2}
                  value={when.value}
                  valueNote={when.note}
                  menu
                  disabled={decide.isPending || when.pending}
                  onPress={when.open}
                />
              ) : null}
            </GroupedList>
          </View>
        ) : null}
        {/* The values it runs with, where it came from and who may decide: one tap away, on a screen of their own. */}
        <GroupedList>
          <GroupedRow
            label={t("approval.requestDetails")}
            chevron
            onPress={() => router.push(`/approval-details/${a.id}`)}
          />
        </GroupedList>
        {pending ? (
          a.canDecide ? (
            // Side by side, each half the row; for a high risk the slide takes a row of its own, over Recusar.
            high ? (
              <View style={styles.stacked}>
                <SlideButton
                  label={draft.edited ? draft.slideLabel : t("approvals.slide")}
                  pending={decide.isPending}
                  disabled={draft.blocked}
                  onConfirm={() => done("approve", always)}
                />
                <Button
                  variant="secondary"
                  wide
                  label={t("mobile.approval.refuse")}
                  disabled={decide.isPending}
                  onPress={() => setRefusing(true)}
                />
              </View>
            ) : (
              <View style={styles.pair}>
                <View style={styles.half}>
                  <Button
                    variant="secondary"
                    wide
                    label={t("mobile.approval.refuse")}
                    disabled={decide.isPending}
                    onPress={() => setRefusing(true)}
                  />
                </View>
                <View style={styles.half}>
                  <Button
                    variant="primary"
                    wide
                    label={
                      draft.edited
                        ? draft.label
                        : approvalAction(a) === "draft"
                          ? t("approval.approve.draft")
                          : t("mobile.approval.approve")
                    }
                    disabled={draft.blocked}
                    loading={decide.isPending}
                    onPress={() => done("approve", always)}
                  />
                </View>
              </View>
            )
          ) : (
            <Text variant="small" tone="muted" style={styles.note}>
              {owner ? t("mobile.approval.onlyOwner", { name: owner }) : t("mobile.approval.onlyAdmins")}
            </Text>
          )
        ) : aheadPhase(a) === "scheduled" && runAt ? (
          <>
            <Text variant="small" tone="muted" style={styles.note}>
              {t("mobile.approval.status.scheduled", { when: runAt })}
            </Text>
            {a.canCancel ? (
              <Button
                variant="secondary"
                wide
                label={t("approval.ahead.cancel")}
                loading={cancelAhead.pending}
                onPress={() => cancelAhead.cancel(a.id, onClose)}
              />
            ) : null}
          </>
        ) : (
          <Text variant="small" tone="muted" style={styles.note}>
            {aheadEndLine(t, a) ?? t(`mobile.approval.status.${a.status === "pending" ? "expired" : a.status}`)}
          </Text>
        )}
      </>
    );
  }

  return (
    <SheetScreen>
      {head}
      <View style={styles.in}>{body}</View>
    </SheetScreen>
  );
}

/**
 * The request's top: the asking agent's face with its name and the channel (where it came from is in its details),
 * the action as the heading, the service's mark with where it acts, its one warning, then the agent's why,
 * whole, in the body's size. `brief`: over the refusal's field, the why left out.
 */
function RequestTop({
  approval: a,
  name,
  channel,
  brief,
}: {
  approval: Approval;
  name: string;
  channel: string | undefined;
  brief: boolean;
}) {
  const { t, i18n } = useTranslation();
  const where = useApprovalWhere(a);
  const said = approvalReason(t, a) ?? approvalLeadRest(a, approvalHeadline(t, a, i18n.language), approvalSaid(a));
  const who = [name, channel ? `#${channel}` : null].filter(Boolean).join(" · ");
  return (
    <View style={styles.top}>
      <View style={styles.meta}>
        <AgentFace agentId={a.agentId} size={20} live={false} />
        <Text variant="subhead" tone="muted" numberOfLines={1} style={styles.shrink}>
          {who || t("mobile.approval.asksYou")}
        </Text>
      </View>
      <Text variant="title2" accessibilityRole="header" style={styles.title}>
        {approvalHeadline(t, a, i18n.language)}
      </Text>
      {/* The service's mark on the words' first line, also when they wrap. */}
      <View style={styles.target}>
        <LineIcon variant="subhead" size={16}>
          <ApprovalMark approval={a} size={16} bare />
        </LineIcon>
        <Text variant="subhead" tone="muted" style={styles.shrink}>
          {where.target}
        </Text>
      </View>
      <ApprovalWarningLine approval={a} large />
      {/* The agent's why in plain words, whole: not a row among the facts. */}
      {!brief && said ? (
        <Text
          variant="body"
          tone="ink2"
          style={styles.why}
          accessibilityLabel={`${t("mobile.approval.sheet.why")}: ${said}`}
        >
          {said}
        </Text>
      ) : null}
      {brief ? null : <ApprovalAheadLine approval={a} />}
    </View>
  );
}

/** About twelve lines of the page's text (24 points each): past it, the text is cut and opens whole on its screen. */
const TEXT_CAP = 12 * 24;

/**
 * What a request will write, in a group under its label ("New description"): the text as the app draws messages, at
 * the page's size; a long one cut at `TEXT_CAP` with a fade, and "See the whole text ›" pushing it whole.
 */
function RequestText({ approval: a }: { approval: Approval }) {
  const { t } = useTranslation();
  const c = useColors();
  const [long, setLong] = useState(false);
  const writes = approvalWrites(a);
  if (!writes) return null;
  return (
    <View>
      <GroupedHeader>{t(`approval.change.${writes.kind}`)}</GroupedHeader>
      <GroupedList>
        <View key="text" style={styles.text}>
          <View style={styles.textCut}>
            {/* Its own height, uncut: whether it runs past the cap. */}
            <View onLayout={(e) => setLong(e.nativeEvent.layout.height > TEXT_CAP + 1)}>
              <MessageText body={writes.text} />
            </View>
          </View>
          {long ? (
            <LinearGradient
              pointerEvents="none"
              colors={[withOpacity(c.raised, 0), c.raised]}
              style={styles.textFade}
            />
          ) : null}
        </View>
        {long ? (
          <GroupedRow
            key="whole"
            label={t("approval.seeWholeText")}
            chevron
            onPress={() => router.push(`/approval-text/${a.id}`)}
          />
        ) : null}
      </GroupedList>
    </View>
  );
}

const styles = StyleSheet.create({
  // The sheet's own bar: its title centered on the grabber's line, × at the end.
  bar: { height: 44, alignItems: "center", justifyContent: "center", marginTop: -12 },
  barEnd: { position: "absolute", right: -2, top: 0, bottom: 0, justifyContent: "center" },
  semibold: { fontWeight: "600" },
  in: { gap: 24 },
  top: { gap: 8 },
  meta: { flexDirection: "row", alignItems: "center", gap: 8 },
  title: { marginTop: 4 },
  target: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  why: { marginTop: 8 },
  // The text inside its group, at the rows' sides; cut at the cap, faded at the cut.
  text: { paddingHorizontal: 16, paddingVertical: 14 },
  textCut: { maxHeight: TEXT_CAP, overflow: "hidden" },
  textFade: { position: "absolute", left: 0, right: 0, bottom: 14, height: 48 },
  shrink: { flexShrink: 1 },
  pair: { flexDirection: "row", gap: 8 },
  stacked: { gap: 8 },
  half: { flex: 1 },
  note: { textAlign: "center" },
});
