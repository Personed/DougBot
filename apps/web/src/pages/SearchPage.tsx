import type { SearchHit } from "@talos/client";
import { relativeTime } from "@talos/client/lib/format";
import { searchHitText } from "@talos/client/lib/message-body";
import {
  formatSearch,
  groupHitsByPlace,
  markTerms,
  SEARCH_SORTS,
  type SearchSort,
  searchTerms,
} from "@talos/client/lib/search-filters";
import { Button, DougSearch, EmptyState, List, PageHeader, Select, TabPanel, Tabs } from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { SearchBox } from "@/components/search/SearchBox";
import { groupHits, hitLink, type SearchFilter, useWorkspaceSearch } from "@/hooks/useWorkspaceSearch";

/**
 * "Buscar no workspace" (`GET …/search`, ADR 0123): words and filter chips (`from:`, `in:`, `has:`, `mentions:`,
 * dates, author type, pinned), recent searches, results by channel with a sort, each opening at its message.
 * Without chips it also finds the team's actions and context items, by kind. `scope`: opened from a channel or DM,
 * which starts as an `in:` chip.
 */
export function SearchPage({
  scope,
  initialQ,
  initialFilter,
  initialSort,
}: {
  scope?: string;
  initialQ?: string;
  initialFilter?: SearchFilter;
  initialSort?: SearchSort;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const ws = useWorkspaceSearch(false, { q: initialQ, filter: initialFilter, sort: initialSort });
  const { chips, setChips, q, filter, setFilter, search, hits, active, filtered, placeOf, dmWith, remember } = ws;
  const { places } = ws;
  const terms = searchTerms(q);
  // The channel or DM it was opened from, once its name is known; only once per scope value, so removing the chip
  // sticks when the channel list refetches.
  const scopedFor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!scope || scopedFor.current === scope) return;
    const place = places.find((p) => p.id === scope);
    if (!place) return;
    scopedFor.current = scope;
    setChips((cs) => (cs.some((c) => c.op === "in") ? cs : [{ op: "in", place }, ...cs]));
  }, [scope, places, setChips]);

  // Sync external URL query changes (e.g. picking a search from ⌘K while already on /search).
  const lastInitialQ = useRef(initialQ);
  useEffect(() => {
    if (initialQ === lastInitialQ.current) return;
    lastInitialQ.current = initialQ;
    if (initialQ !== undefined && initialQ !== ws.input) ws.setInput(initialQ);
  }, [initialQ, ws]);

  // Keep q, kind, and explicit sort synced to URL search params.
  useEffect(() => {
    const nextIn = chips.find((c) => c.op === "in")?.place.id ?? scope;
    const removedInitialIn = Boolean(
      scope && scopedFor.current === scope && !chips.some((c) => c.op === "in" && c.place.id === scope),
    );
    const urlIn = removedInitialIn ? undefined : nextIn;
    const urlQ = q.trim() || undefined;
    const urlKind = !filtered && filter !== "all" ? filter : undefined;
    const urlSort = ws.rawSort ?? undefined;
    if (urlIn === scope && urlQ === initialQ && urlKind === initialFilter && urlSort === initialSort) return;
    void navigate({
      to: "/org/$orgId/search",
      params: { orgId: org.id },
      search: {
        ...(urlIn ? { in: urlIn } : {}),
        ...(urlQ ? { q: urlQ } : {}),
        ...(urlKind ? { kind: urlKind } : {}),
        ...(urlSort ? { sort: urlSort } : {}),
      },
      replace: true,
    });
  }, [chips, scope, q, filtered, filter, ws.rawSort, initialQ, initialFilter, initialSort, navigate, org.id]);

  const results = (
    <>
      {!active && (
        <EmptyState size="panel" icon="search">
          {t("searchPage.hint")}
        </EmptyState>
      )}
      {active && search.isLoading && <LoadingList count={4} avatar={false} />}
      {active && search.isError && !search.data && (
        <ErrorState error={search.error} onRetry={() => void search.refetch()} />
      )}
      {active && search.isSuccess && hits.length === 0 && (
        <EmptyState
          size="panel"
          art={<DougSearch />}
          actions={<Button onClick={ws.clear}>{t("filters.clearSearch")}</Button>}
        >
          {t("searchPage.empty", { q: formatSearch(chips, q) })}
        </EmptyState>
      )}
      {active && hits.length > 0 && (
        <div className="search-results__bar">
          <p className="small muted" style={{ margin: 0 }} role="status">
            {hits.length >= ws.limit
              ? t("searchPage.countMore", { count: ws.limit })
              : t("searchPage.count", { count: hits.length })}
          </p>
          {filtered && (
            <Button size="sm" variant="ghost" icon="close" onClick={() => setChips([])}>
              {t("searchPage.filtersApplied", { count: chips.length })}
            </Button>
          )}
          <Select
            size="sm"
            aria-label={t("searchPage.sort.label")}
            value={ws.sort}
            onValueChange={ws.setSort}
            options={SEARCH_SORTS.map((s) => ({ value: s, label: t(`searchPage.sort.${s}`) }))}
          />
        </div>
      )}
      {groupHits(hits).map(([kind, list]) =>
        kind === "message" ? (
          groupHitsByPlace(list).map((group) => {
            const place = placeOf(group.channelId);
            // A group by its shown name ("Café Aurora"), as written: never its address in capitals.
            const placeHeading = place
              ? place.dm
                ? t("searchPage.dm", { name: place.name })
                : (place.label ?? `#${place.name}`)
              : "";
            const heading =
              group.thread && placeHeading
                ? `${placeHeading} › ${group.thread.title || t("searchPage.panel.threadIn", { channel: place?.label ?? place?.name ?? "" })}`
                : placeHeading;
            return (
              <section key={`message-${group.key}`} className="section section--tight" aria-label={heading}>
                <h2 className="ac-eyebrow" style={{ margin: 0, textTransform: "none", letterSpacing: "normal" }}>
                  {heading}
                </h2>
                <List>
                  {group.hits.map((h) => (
                    <HitRow
                      key={h.sourceId}
                      orgId={org.id}
                      hit={h}
                      terms={terms}
                      channelId={place ? group.channelId : undefined}
                      dm={dmWith(group.channelId)}
                      onOpen={remember}
                    />
                  ))}
                </List>
              </section>
            );
          })
        ) : (
          <section
            key={kind}
            className="section section--tight"
            aria-label={t(`searchPage.kinds.${kind as "message"}`)}
          >
            <h2 className="ac-eyebrow" style={{ margin: 0 }}>
              {t(`searchPage.kinds.${kind as "message"}`)}
            </h2>
            <List>
              {list.map((h) => {
                const c = placeOf(h.channelIds[0]);
                return (
                  <HitRow
                    key={`${h.kind}-${h.sourceId}`}
                    orgId={org.id}
                    hit={h}
                    terms={terms}
                    channelId={c?.id}
                    dm={dmWith(c?.id)}
                    channel={c?.name}
                    onOpen={remember}
                  />
                );
              })}
            </List>
          </section>
        ),
      )}
    </>
  );

  return (
    <div className="page page--full">
      <PageHeader title={t("searchPage.title")} meta={t("searchPage.subtitle")} />
      <SearchBox
        chips={chips}
        onChipsChange={setChips}
        text={ws.input}
        onTextChange={ws.setInput}
        onSubmit={remember}
        onClear={ws.clear}
        directory={ws.directory}
        words={ws.words}
        recent={ws.recent}
        onPickRecent={ws.pickRecent}
        onClearRecent={() => ws.saveRecent([])}
      />
      {filtered ? (
        <>
          <p className="small muted" style={{ margin: 0 }}>
            {t("searchPage.kinds.message")} · {t("searchPage.hint")}
          </p>
          {results}
        </>
      ) : (
        <Tabs
          value={filter}
          onValueChange={setFilter}
          label={t("searchPage.filter")}
          items={[
            { value: "all", label: t("searchPage.all") },
            { value: "action", label: t("searchPage.kinds.action") },
            { value: "message", label: t("searchPage.kinds.message") },
            { value: "context_item", label: t("searchPage.kinds.context_item") },
          ]}
        >
          <TabPanel value={filter}>{results}</TabPanel>
        </Tabs>
      )}
    </div>
  );
}

/**
 * One hit: its author's face and name, when, the text. A message opens at itself: a reply in its thread, a DM's
 * message in the DM (the channel route only knows channels).
 */
function HitRow({
  orgId,
  hit,
  terms,
  channelId,
  dm,
  channel,
  onOpen,
}: {
  orgId: string;
  hit: SearchHit;
  terms: readonly string[];
  channelId?: string;
  /** Who the DM is with, when the hit's place is a DM. */
  dm?: { type: "person" | "agent"; id: string };
  /** Shown in the line (hits not grouped by channel). */
  channel?: string;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const marked = markTerms(searchHitText(t, hit), terms).map((s, i) =>
    s.mark ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: segments of one fixed text
      <mark key={i} className="search-hit__mark">
        {s.text}
      </mark>
    ) : (
      s.text
    ),
  );
  // An action's title is the tool's id: people see who did it instead.
  const meta = [
    hit.kind === "message" || hit.kind === "action" ? (hit.author?.name ?? null) : hit.title,
    channel ? t("searchPage.inChannel", { channel }) : null,
    relativeTime(t, i18n.language, hit.createdAt),
  ]
    .filter(Boolean)
    .join(" · ");
  // A message is a MediaRow: its face and who, where and when on one line, the words under them; other hits start
  // with their text.
  const body =
    hit.kind === "message" && hit.author ? (
      <span className="search-hit ac-mediarow ac-mediarow--row">
        <span className="ac-mediarow__face">
          <ActorAvatar actor={hit.author} name={hit.author.name} size="sm" />
        </span>
        <span className="ac-mediarow__head small muted">{meta}</span>
        <span className="ac-mediarow__body">{marked}</span>
      </span>
    ) : (
      <span className="search-hit">
        <span className="list-col">
          <span className="small muted">{meta}</span>
          <span>{marked}</span>
        </span>
      </span>
    );
  const link = hitLink(orgId, hit, channelId, dm);
  if (!link) return <div className="ac-list__row">{body}</div>;
  return (
    <Link {...link} onClick={onOpen} className="ac-list__row">
      {body}
    </Link>
  );
}
