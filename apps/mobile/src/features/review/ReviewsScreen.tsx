import {
  filterReviews,
  firstTab,
  mixedIn,
  type ReviewWho,
  reviewTabsByWho,
  teamPeople,
  useApi,
  useVideoReviews,
  type VideoReviewSummary,
} from "@talos/client";
import { Image } from "expo-image";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { RefreshControl, StyleSheet, View } from "react-native";
import {
  Button,
  Chip,
  EmptyState,
  Filters,
  GroupedList,
  GroupedRow,
  IconButton,
  PersonAvatar,
  PULL_TINT,
  PullOrbit,
  Segmented,
  SkeletonList,
} from "@/ui";
import { router } from "@/ui/navigation";
import { GlassChips, GlassLabel, GlassSegment } from "../portal/glass-parts";
import { matches } from "../search/logic";
import { AgentFace, Face } from "../shared/Face";
import { useColors, useDirectory, useMeId, useOrgId, usePullRefresh, useWhen } from "../shared/hooks";
import { PushedLargeTitle } from "../shared/PushedLargeTitle";
import { RetryLine } from "../shared/TeamSkyEmpty";
import { useTabHeader } from "../shared/tabHeader";
import { TabScreen } from "../shell/TabScreen";
import { DESIGN_THUMB_WIDTH, designCoverUrl, reviewThumbnailKind } from "./design-logic";
import { statusIcon, statusTone } from "./logic";
import { ownSource, useReviewWords } from "./media";
import { FeaturedReview } from "./ReviewFeature";
import { openSendWork } from "./SendWorkScreen";
import { filterRow, pickInRow, type RowState } from "./team-logic";

/** The Revisão tab's chips (the redesign's `rev`): what waits to be seen, what went back with changes, what passed. */
type Chip3 = "open" | "changes" | "approved";

/** Opens one video's Revisor. */
export const openReview = (id: string) => router.push(`/review/${id}`);

/**
 * Revisão on the phone, by who made the work (docs/adr/doug-0015-team-work-review.md, the web's tabs): Meus ajustes
 * (once I sent work: the changes asked of me), Agentes and Equipe, each with what waits. Under them one sideways row:
 * Equipe's people, Vídeos or Peças where the tab holds both, and Para revisar or Todos. "Mandar para revisão" sends
 * one's own work. A row opens the work's Revisor.
 */
export function ReviewsScreen({ tab = false }: { tab?: boolean }) {
  const w = useReviewWords();
  const { t } = useTranslation();
  const orgId = useOrgId();
  const meId = useMeId() ?? "";
  const reviews = useVideoReviews(orgId);
  const pull = usePullRefresh(reviews.refetch);
  const everything = reviews.data ?? [];
  const tabs = reviewTabsByWho(everything, meId);
  const [who, setWho] = useState<ReviewWho>("agents");
  // It opens on the tab with work waiting once the list is in, and then stays where the person puts it.
  const picked = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the list (and who I am) first arrive
  useEffect(() => {
    if (picked.current || !reviews.isSuccess || !meId) return;
    picked.current = true;
    setWho(firstTab(tabs));
  }, [reviews.isSuccess, meId]);
  const shownWho = tabs.some((x) => x.key === who) ? who : "agents";
  const [row, setRow] = useState<RowState>({ person: null, medium: "all", status: "open" });
  const [chip, setChip] = useState<Chip3>("open");
  // Procurar in place (the Revisão tab): the pieces whose title, agent or sender holds what is typed.
  const [query, setQuery] = useState("");
  const people = teamPeople(everything, meId);
  const person = shownWho === "team" && people.some((p) => p.id === row.person) ? row.person : null;
  const mixed = mixedIn(everything, shownWho, meId);
  const medium = mixed ? row.medium : "all";
  const list = filterReviews(everything, { who: shownWho, person, medium, status: row.status }, meId);
  const open = filterReviews(everything, { who: shownWho, person, medium, status: "open" }, meId).length;
  const filters = filterRow(
    { who: shownWho, people, mixed, open, person, medium, status: row.status },
    {
      everyone: w.team.everyone,
      video: w.team.medium.video,
      design: w.team.medium.design,
      open: shownWho === "mine" ? w.editor.toDo : w.filters.open,
      all: w.filters.all,
    },
  );
  const send = () => openSendWork();
  const tabHeader = useTabHeader();
  const header = {
    ...tabHeader,
    actions: [{ icon: "plus" as const, sf: "plus" as const, label: w.team.send, onPress: send }, ...tabHeader.actions],
  };
  const empty =
    shownWho === "mine"
      ? { title: w.team.emptyMine, text: w.team.emptyMineText }
      : shownWho === "team"
        ? { title: w.team.emptyTeam, text: w.team.emptyTeamText }
        : { title: w.team.emptyAgents, text: w.team.emptyAgentsText };
  const body = (
    <View style={styles.in}>
      <Segmented
        wide
        value={shownWho}
        onChange={(v) => setWho(v as ReviewWho)}
        items={tabs.map((x) => ({
          key: x.key,
          label: w.team.tabs[x.key],
          ...(x.waiting > 0 ? { count: x.waiting } : {}),
        }))}
      />
      <View style={styles.row}>
        <Filters items={filters.items} value={filters.value} onChange={(key) => setRow((r) => pickInRow(r, key))} />
      </View>
      {reviews.isLoading ? (
        <SkeletonList rows={4} />
      ) : reviews.isError && !reviews.data ? (
        // The same line as every tab's failed load (Decisões, Portal): what happened and "Tentar de novo".
        <RetryLine onRetry={() => void reviews.refetch()} />
      ) : list.length === 0 ? (
        <EmptyState
          size="page"
          agent
          title={empty.title}
          subtitle={empty.text}
          action={
            shownWho === "team" ? (
              <Button variant="primary" icon="plus" label={w.team.send} onPress={send} />
            ) : undefined
          }
        />
      ) : (
        <GroupedList>
          {list.map((r) => (
            <ReviewRow key={r.id} review={r} mine={r.sender?.id === meId} />
          ))}
        </GroupedList>
      )}
    </View>
  );
  // The Revisão tab in the redesign (docs/adr/doug-0057-redesign-vidro-celular.md, rule 15): chips over the list, the first
  // piece to see opened in place (its timeline, its notes, Aprovar and Comentar no vídeo), the rest under it.
  if (tab) {
    const chosen = filterReviews(
      everything,
      { who: shownWho, person, medium, status: chip === "open" ? "open" : "all" },
      meId,
    )
      .filter((r) => chip === "open" || r.status === chip)
      .filter((r) => matches(query, r.title, r.agent?.name, r.sender?.name));
    const featured = chip === "open" ? chosen[0] : undefined;
    const rest = featured ? chosen.slice(1) : chosen;
    // Equipe's people and Vídeos or Peças stay a row of their own, only where the list is long enough to need them (the
    // mockups' Revisão has the status chips alone); the status is the chips'.
    const narrow =
      (reviews.data?.length ?? 0) > NARROW_AFTER ? filters.items.filter((x) => !x.key.startsWith("status:")) : [];
    const narrowValue = filters.value.filter((x) => !x.startsWith("status:"));
    const below = (
      <View>
        {tabs.length > 1 && tabs.some((x) => x.key !== "agents" && x.waiting > 0) ? (
          <View style={styles.who}>
            <GlassSegment
              value={shownWho}
              onChange={(v) => setWho(v as ReviewWho)}
              items={tabs.map((x) => ({
                key: x.key,
                label: x.waiting > 0 ? `${w.team.tabs[x.key]} · ${x.waiting}` : w.team.tabs[x.key],
              }))}
            />
          </View>
        ) : null}
        <GlassChips
          value={chip}
          onChange={(k) => setChip(k as Chip3)}
          items={[
            { key: "open", label: t("mobile.vidro.board.review.toSee"), count: open },
            { key: "changes", label: w.status.changes },
            { key: "approved", label: t("mobile.vidro.board.review.approved") },
          ]}
        />
        {narrow.length > 0 ? (
          <View style={styles.narrow}>
            <Filters items={narrow} value={narrowValue} onChange={(key) => setRow((r) => pickInRow(r, key))} />
          </View>
        ) : null}
      </View>
    );
    return (
      <TabScreen
        title={w.title}
        {...header}
        find={{ query, onQuery: setQuery }}
        refreshControl={
          <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={PULL_TINT} />
        }
        pullMark={<PullOrbit refreshing={pull.refreshing} />}
        below={reviews.isLoading || (reviews.isError && !reviews.data) ? null : below}
      >
        <View style={styles.in}>
          {reviews.isLoading ? (
            <SkeletonList rows={4} />
          ) : reviews.isError && !reviews.data ? (
            <RetryLine onRetry={() => void reviews.refetch()} />
          ) : chosen.length === 0 && query.trim() ? (
            <EmptyState size="inline" title={t("mobile.find.nothing", { q: query.trim() })} />
          ) : chosen.length === 0 ? (
            <EmptyState
              size="page"
              agent
              title={empty.title}
              subtitle={empty.text}
              action={
                shownWho === "team" ? (
                  <Button variant="primary" icon="plus" label={w.team.send} onPress={send} />
                ) : undefined
              }
            />
          ) : (
            <>
              {featured ? (
                <FeaturedReview review={featured} canDecide={shownWho !== "mine"} onOpen={openReview} />
              ) : null}
              {rest.length > 0 ? (
                <View>
                  {featured ? <GlassLabel inset={16}>{t("mobile.vidro.board.review.others")}</GlassLabel> : null}
                  <GroupedList>
                    {rest.map((r) => (
                      <ReviewRow key={r.id} review={r} mine={r.sender?.id === meId} />
                    ))}
                  </GroupedList>
                </View>
              ) : null}
            </>
          )}
        </View>
      </TabScreen>
    );
  }
  return (
    <PushedLargeTitle
      title={w.title}
      grouped
      right={<IconButton icon="plus" label={w.team.send} onPress={send} />}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} />}
    >
      {body}
    </PushedLargeTitle>
  );
}

function ReviewRow({ review: r, mine }: { review: VideoReviewSummary; mine: boolean }) {
  const w = useReviewWords();
  const when = useWhen();
  const api = useApi();
  const orgId = useOrgId();
  const c = useColors();
  const dir = useDirectory();
  const thumb = reviewThumbnailKind(r);
  const coverUri = designCoverUrl(api.videoReviews?.pageUrl, orgId, r, DESIGN_THUMB_WIDTH);
  const [coverFailed, setCoverFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset error state when another cover arrives
  useEffect(() => {
    setCoverFailed(false);
  }, [coverUri]);
  // A design piece stands for itself with its first slide's light preview (docs/adr/doug-0010-design-review.md).
  const cover =
    thumb.kind === "design-image" && coverUri && !coverFailed ? (
      <Image
        source={ownSource(coverUri, coverUri)}
        cachePolicy="memory-disk"
        recyclingKey={coverUri}
        style={[styles.cover, { backgroundColor: c.sunken }]}
        contentFit="cover"
        onError={() => setCoverFailed(true)}
      />
    ) : null;
  const facts = [
    r.client,
    w.version(r.version),
    r.agent ? w.by(r.agent.name) : r.sender ? w.editor.sentBy(r.sender.name) : "",
    r.openNotes > 0 ? w.notesOpen(r.openNotes) : "",
    when.short(r.updatedAt),
  ].filter(Boolean);
  return (
    <GroupedRow
      label={r.title}
      labelLines={2}
      sub={facts.join(" · ")}
      subLines={2}
      media
      leading={
        cover ??
        (r.agent ? (
          <AgentFace agentId={r.agent.id} size={36} live={false} />
        ) : r.sender ? (
          // An editor's own delivery: their face, as the web's list.
          dir.memberById.has(r.sender.id) ? (
            <Face who={{ type: "person", id: r.sender.id }} size={36} live={false} />
          ) : (
            // Someone the directory doesn't know (yet): their initials, never a question mark.
            <PersonAvatar name={r.sender.name} size={36} />
          )
        ) : undefined)
      }
      icon={cover || r.agent || r.sender ? undefined : r.medium === "design" ? "image" : "play"}
      below={
        <View style={styles.chip}>
          {mine && r.status === "changes" ? (
            // Changes asked of me: mine to make (the web's "Ajuste para fazer").
            <Chip tone="wait" icon="pen" label={w.editor.toDo} />
          ) : (
            <Chip tone={statusTone(r.status)} icon={statusIcon(r.status)} label={w.status[r.status]} />
          )}
        </View>
      }
      chevron
      onPress={() => openReview(r.id)}
    />
  );
}

/** Past this many pieces the list offers its narrower filters (who sent it, videos or pieces). */
const NARROW_AFTER = 6;

const styles = StyleSheet.create({
  // The pills reach the screen's edges (they scroll sideways), past the list's side margin.
  row: { marginHorizontal: -16 },
  who: { paddingHorizontal: 16, paddingBottom: 10, flexDirection: "row" },
  narrow: { paddingBottom: 10 },
  in: { paddingHorizontal: 16, gap: 16 },
  chip: { marginTop: 6 },
  cover: { width: 36, height: 45, borderRadius: 6 },
});
