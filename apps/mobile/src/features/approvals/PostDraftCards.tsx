import { type Approval, type PostDraft, useApprovalsDeciding, useDecideApproval } from "@talos/client";
import { editableOf, useApprovalDraft } from "@talos/client/lib/approval-draft";
import { POST_NETWORK_NAMES, postDraftLink, postDraftState, postDraftVerb } from "@talos/client/lib/post-drafts";
import * as Clipboard from "expo-clipboard";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type AccessibilityActionEvent, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { openLink } from "@/lib/open-link";
import { Button, haptics, IconButton, SlideButton, Text, useToast } from "@/ui";
import { AskCard, useAskStore } from "../chat/asks";
import { useColors, useOrgId } from "../shared/hooks";
import { ApprovalDraftPreview, useMobileDraftButton } from "./ApprovalDraftSheet";
import { ApprovalMark, useApproveNow } from "./parts";
import {
  POST_CARD_GAP,
  POST_ROW_SIDE,
  postCardWidth,
  postEndKey,
  postEndTone,
  postSnapInterval,
  postWordsQuiet,
} from "./post-draft-look";

type Draft = Approval & { post: PostDraft };

/**
 * Posts and direct messages an agent drafted on X, Instagram or LinkedIn (docs/adr/doug-0140-post-draft-cards.md), as
 * the web draws them: on the request card, each one as the post it will be (the network's mark, the account, its words,
 * what it carries, who a message goes to), side by side in a row that stops on each card, Descartar and Postar under
 * it. Nothing goes out until its button is pressed. Its words may be edited first, as any outbound message's
 * (docs/adr/doug-0131-editable-approval-drafts.md).
 */
export function PostDraftsAsk({ items }: { items: Draft[] }) {
  const { t } = useTranslation();
  const first = items[0];
  if (!first) return null;
  const waiting = items.filter((a) => a.status === "pending");
  const mine = waiting.some((a) => a.canDecide);
  // The agent's words over its drafts stay while any waits, whichever card carried them; none waiting, none.
  const lead = waiting.length > 0 ? (items.find((a) => a.why)?.why ?? t("approval.post.lead")) : "";
  return (
    <AskCard
      id={first.id}
      kind="approval"
      headless
      agentId={first.agentId}
      // Who decides is said on each card that waits, where its buttons would be.
      waitsFor={mine ? "you" : null}
      heading={{ title: t("approval.post.row") }}
      lead={lead}
      body={<PostDraftRow items={items} />}
      ended={waiting.length === 0}
    />
  );
}

/** The drafts side by side, edge to edge across the request card; one alone takes the whole width. */
function PostDraftRow({ items }: { items: Draft[] }) {
  const { t } = useTranslation();
  const [row, setRow] = useState(0);
  const [at, setAt] = useState(0);
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const width = postCardWidth(row, items.length);
  const step = width === null ? 0 : postSnapInterval(width);
  const several = items.length > 1;
  // A screen reader swipes up and down to move between drafts, as the web's previous and next.
  const go = (to: number) => {
    const next = Math.max(0, Math.min(items.length - 1, to));
    setAt(next);
    scroller.current?.scrollTo({ x: next * step, animated: true });
  };
  const onAction = (e: AccessibilityActionEvent) => {
    if (e.nativeEvent.actionName === "increment") go(at + 1);
    else if (e.nativeEvent.actionName === "decrement") go(at - 1);
  };
  return (
    <ScrollView
      ref={scroller}
      horizontal
      scrollEnabled={several}
      showsHorizontalScrollIndicator={false}
      decelerationRate="fast"
      snapToInterval={several && step > 0 ? step : undefined}
      disableIntervalMomentum
      onLayout={(e) => setRow(e.nativeEvent.layout.width)}
      onMomentumScrollEnd={(e) => {
        if (step > 0) setAt(Math.round(e.nativeEvent.contentOffset.x / step));
      }}
      accessibilityLabel={t("approval.post.row")}
      accessibilityRole={several ? "adjustable" : undefined}
      accessibilityActions={
        several
          ? [
              { name: "increment", label: t("approval.draft.next") },
              { name: "decrement", label: t("approval.draft.previous") },
            ]
          : undefined
      }
      onAccessibilityAction={several ? onAction : undefined}
      style={styles.row}
      contentContainerStyle={styles.track}
    >
      {width === null
        ? null
        : items.map((a) => (
            <View key={a.id} style={{ width }}>
              <PostDraftCard approval={a} />
            </View>
          ))}
    </ScrollView>
  );
}

/** One draft, as the post it will be. Decided, it keeps its words and says how it ended. */
function PostDraftCard({ approval: a }: { approval: Draft }) {
  const { t } = useTranslation();
  const c = useColors();
  const { post } = a;
  const state = postDraftState(a);
  const network = POST_NETWORK_NAMES[post.network];
  const link = postDraftLink(a);
  const editing = Boolean(useApprovalDraft(a.id));
  const waiting = state === "waiting";
  const words = post.text ? (
    <Text variant="body" tone={postWordsQuiet(state) ? "muted" : "ink"} selectable>
      {post.text}
    </Text>
  ) : null;
  return (
    <View
      style={[styles.card, { backgroundColor: c.sunken, borderColor: c.line }]}
      accessibilityLabel={`${network} · ${post.account ?? ""}`}
    >
      <View style={styles.head}>
        <ApprovalMark approval={a} size={24} bare />
        <View style={styles.who}>
          <Text variant="title" tone="ink">
            {post.account ?? network}
          </Text>
          {/* The mark says the network: a message says what it is, a post says nothing more (as on the web). */}
          {post.kind === "message" ? (
            <Text variant="footnote" tone="muted">
              {t("approval.post.message")}
            </Text>
          ) : null}
        </View>
        {!editing && post.text ? <CopyText text={post.text} /> : null}
      </View>
      {post.to ? (
        <Text variant="footnote" tone="muted">
          {t("approval.post.to", { to: post.to })}
        </Text>
      ) : null}
      {waiting && a.canDecide && editableOf(a) ? <ApprovalDraftPreview approval={a} read={words} /> : words}
      {post.media > 0 || post.link ? (
        <Text variant="footnote" tone="muted">
          {post.link ?? t("approval.post.media")}
        </Text>
      ) : null}
      <View style={styles.foot}>
        {waiting ? (
          a.canDecide ? (
            <PostDraftButtons approval={a} />
          ) : (
            <Text variant="footnote" tone="muted">
              {t("approval.waitingAdmin")}
            </Text>
          )
        ) : (
          <View style={styles.state}>
            <Text variant="footnote" tone={postEndTone(state)} style={styles.semibold}>
              {t(postEndKey(state, post))}
            </Text>
            {link ? (
              <Pressable accessibilityRole="link" hitSlop={LINK_SLOP} onPress={() => openLink(link)}>
                <Text variant="footnote" tone="ink2" style={styles.semibold}>
                  {t("approval.post.see", { network })}
                </Text>
              </Pressable>
            ) : null}
          </View>
        )}
      </View>
    </View>
  );
}

/**
 * Descartar (one tap, no reason asked: the card says it was discarded) and Postar or Enviar, the same approving as the
 * request card of one (`useApproveNow`: its haptic and toast), held to confirm when the request is high risk.
 */
function PostDraftButtons({ approval: a }: { approval: Draft }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const toast = useToast();
  const asks = useAskStore();
  const deciding = useApprovalsDeciding(orgId, [a.id]);
  const decide = useDecideApproval(orgId);
  const { approve, pending, high } = useApproveNow(a, () => asks?.settle(a.id));
  const draft = useMobileDraftButton(a);
  const verb = postDraftVerb(a.post);
  const busy = pending || decide.isPending || deciding;
  const discard = () =>
    decide.mutate(
      { id: a.id, decision: "refuse" },
      {
        onSuccess: () => {
          haptics.medium();
          asks?.settle(a.id);
        },
        onError: () => toast({ title: t("mobile.app.failed"), icon: "x" }),
      },
    );
  return (
    // Side by side, each half the row; a slide's longer words ("Deslize para enviar") take a row of their own.
    <View style={high ? styles.actsStacked : styles.acts}>
      <View style={high ? null : styles.act}>
        <Button
          variant="secondary"
          size="card"
          wide
          label={t("approval.post.discard")}
          disabled={busy}
          onPress={discard}
        />
      </View>
      <View style={high ? null : styles.act}>
        {high ? (
          <SlideButton
            size="card"
            label={verb === "post" ? t("approval.draft.slidePublish") : t("approval.draft.slideSend")}
            pending={busy}
            disabled={draft.blocked}
            onConfirm={() => approve()}
          />
        ) : (
          <Button
            variant="primary"
            size="card"
            wide
            label={t(`approval.post.${verb}`)}
            disabled={busy || draft.blocked}
            onPress={() => approve()}
          />
        )}
      </View>
    </View>
  );
}

/** Copies the draft's words; the icon says it did for a moment. */
function CopyText({ text }: { text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <IconButton
      small
      icon={copied ? "check" : "copy"}
      label={copied ? t("approval.post.copied") : t("approval.post.copy")}
      onPress={() => {
        void Clipboard.setStringAsync(text).then(() => {
          haptics.light();
          setCopied(true);
        });
      }}
    />
  );
}

const LINK_SLOP = { top: 13, bottom: 13 };

const styles = StyleSheet.create({
  // Edge to edge across the request card (its 16-point sides), the first draft starting where its words do.
  row: { marginHorizontal: -POST_ROW_SIDE },
  track: { paddingHorizontal: POST_ROW_SIDE, gap: POST_CARD_GAP },
  // A draft: 16 inside, its parts 8 apart; the foot keeps to the bottom so the buttons of a row line up.
  card: {
    flexGrow: 1,
    padding: 16,
    gap: 8,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  who: { flex: 1, minWidth: 0 },
  foot: { marginTop: "auto", paddingTop: 4 },
  acts: { flexDirection: "row", gap: 8 },
  actsStacked: { gap: 8 },
  act: { flex: 1, minWidth: 0 },
  state: { flexDirection: "row", flexWrap: "wrap", alignItems: "baseline", columnGap: 12, rowGap: 4 },
  semibold: { fontWeight: "600" },
});
