import type { PortalClientSummary, PortalPipelineEntry } from "@talos/client";
import { useApi, useArtifact, useChannels, usePortalPipeline } from "@talos/client";
import { previewKindOfName } from "@talos/client/lib/files";
import { daysBetween, formatTime, relativeTime, whenAt } from "@talos/client/lib/format";
import {
  pipelineClients,
  pipelineFocusHas,
  pipelineSteps,
  portalClientName,
  portalWhen,
} from "@talos/client/lib/portal";
import { EmptyState, FilterToggle, Icon, SearchField } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { Fragment, type ReactNode, useDeferredValue, useState } from "react";
import { useTranslation } from "react-i18next";
import { usePreviewUrl } from "@/components/artifacts/FileView";
import { ErrorState, LoadingCards } from "@/components/Loading";
import { COMPACT_QUERY, useMediaQuery } from "@/components/NavDrawer";
import { useOrg } from "@/components/org-context";
import { ClientMark, usePortalClientColors, usePortalClientLogos } from "./client-color";
import { HiddenClients } from "./client-edit";
import { clientRing, entrySearch, PortalOverview, PortalRing } from "./PortalOverview";
import { usePortalClientsQuery } from "./portal-link";
import { portalHomeMode, usePortalSearch } from "./search";
import "@/pages/portal-home.css";

type Mode = ReturnType<typeof portalHomeMode>;

/** The client's answers in the pipeline: an adjustment with the client's words, the newest first. */
const repliesOf = (entries: readonly PortalPipelineEntry[]) =>
  entries.filter((e) => e.note).sort((a, b) => replyTime(b) - replyTime(a) || a.title.localeCompare(b.title));

/** When the client answered: its note's own time when the portal says it, else the work's last change. */
const replyTime = (e: PortalPipelineEntry) => (e.noteAt ? Date.parse(e.noteAt) || 0 : 0) || e.updatedAt;

/** What is scheduled to go out, the soonest first. */
const scheduledOf = (entries: readonly PortalPipelineEntry[]) =>
  entries
    .filter((e) => e.stage === "scheduled")
    .sort((a, b) => (a.postOn ?? "").localeCompare(b.postOn ?? "") || a.title.localeCompare(b.title));

/** Whether a name or a piece of work answers the search, without case or accents. */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * The portal's first screen in the redesign (docs/adr/doug-0055-redesign-vidro.md): a row of chips that switch what
 * it shows (the clients, their replies, what is scheduled, or the full overview of before: stat tiles, the pipeline
 * and its stages), then the clients' cards, each with its mark, the share of its work the client approved as a ring,
 * how many are approved and waiting and when the client last opened its link, and the client's latest reply with
 * "Responder". Which one is in the address (`view`), so a link and Back work; an old link with the full overview's
 * filters still opens it.
 */
export function PortalHome({
  clients,
  hidden,
}: {
  clients: PortalClientSummary[];
  /** The clients the team hid, for who may show them again (empty for anyone else). */
  hidden: readonly { client: string }[];
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const { search, go } = usePortalSearch();
  const mode = portalHomeMode(search);
  const pipeline = usePortalPipeline(org.id);
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query.trim());
  const entries = pipeline.data?.entries ?? [];
  const names = clients.map((c) => c.client);
  const replies = repliesOf(entries);
  const scheduled = scheduledOf(entries);
  const pick = (next: Mode) => go(next === "clients" ? {} : { view: next === "full" ? "board" : next }, true);
  const chips: { mode: Mode; label: string }[] = [
    { mode: "clients", label: t("portalHome.chips.clients", { count: clients.length }) },
    { mode: "replies", label: t("portalHome.chips.replies", { count: replies.length }) },
    { mode: "scheduled", label: t("portalHome.chips.scheduled", { count: scheduled.length }) },
    { mode: "full", label: t("portalHome.chips.full") },
  ];
  const matches = (e: PortalPipelineEntry) =>
    !deferred || fold(`${portalClientName(e.client)} ${e.title}`).includes(fold(deferred));

  return (
    <div className="ph" data-mode={mode}>
      <div className="ph-bar">
        <fieldset className="ph-chips" aria-label={t("portalHome.views")}>
          {chips.map((chip) => (
            <FilterToggle
              key={chip.mode}
              className="ph-chip"
              pressed={mode === chip.mode}
              onPressedChange={() => pick(chip.mode)}
            >
              {chip.label}
            </FilterToggle>
          ))}
        </fieldset>
        {mode !== "full" && (
          <SearchField
            size="sm"
            className="ph-search"
            placeholder={t("portalHome.search")}
            aria-label={t("portalHome.search")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery("")}
            clearLabel={t("portalHome.clearSearch")}
          />
        )}
      </div>
      {mode === "full" ? (
        <PortalOverview clients={clients} hidden={hidden} />
      ) : pipeline.isLoading ? (
        <LoadingCards count={3} />
      ) : !pipeline.data ? (
        <ErrorState error={pipeline.error} onRetry={() => void pipeline.refetch()} />
      ) : mode === "replies" ? (
        <section className="ph-part" aria-label={t("portalHome.replies")}>
          {replies.length === 0 ? (
            <EmptyState size="panel" icon="approve" title={t("portalHome.noReplies")}>
              {t("portalHome.noRepliesText")}
            </EmptyState>
          ) : (
            <Found found={replies.filter(matches)} query={deferred}>
              {(shown) => (
                <ul className="ph-list">
                  {shown.map((e) => (
                    <li key={`${e.client}/${e.kind}/${e.id}`}>
                      <Reply entry={e} />
                    </li>
                  ))}
                </ul>
              )}
            </Found>
          )}
        </section>
      ) : mode === "scheduled" ? (
        <section className="ph-part" aria-label={t("portalHome.scheduled")}>
          {scheduled.length === 0 ? (
            <EmptyState size="panel" icon="calendar" title={t("portalHome.noScheduled")}>
              {t("portalHome.noScheduledText")}
            </EmptyState>
          ) : (
            <Found found={scheduled.filter(matches)} query={deferred}>
              {(shown) => (
                <ul className="ph-list">
                  {shown.map((e) => (
                    <li key={`${e.client}/${e.kind}/${e.id}`}>
                      <Scheduled entry={e} />
                    </li>
                  ))}
                </ul>
              )}
            </Found>
          )}
        </section>
      ) : (
        <>
          <Clients clients={clients} names={names} entries={entries} query={deferred} />
          {replies[0] && !deferred && (
            <section className="ph-part" aria-labelledby="ph-last">
              <h2 className="vd-label ph-label" id="ph-last">
                {t("portalHome.lastReply")}
              </h2>
              <Reply entry={replies[0]} />
            </section>
          )}
          <HiddenClients hidden={hidden} />
        </>
      )}
    </div>
  );
}

/** A list that the search may empty: what it found, or a line saying it found nothing. */
function Found<T>({ found, query, children }: { found: T[]; query: string; children: (found: T[]) => ReactNode }) {
  const { t } = useTranslation();
  if (found.length === 0) return <EmptyState size="panel" icon="search" title={t("portalHome.noMatch", { query })} />;
  return <>{children(found)}</>;
}

/** When the client last opened its link: the clock today, else the day (docs/adr/doug-0055-redesign-vidro.md). */
const visitText = (t: TFunction, locale: string, iso: string) =>
  t("portalHome.visited", {
    when: daysBetween(iso, new Date()) === 0 ? formatTime(locale, iso) : whenAt(t, locale, iso),
  });

/**
 * When each client last opened its own link, by the client's id: only a server that keeps its own portal knows
 * (`approvalPortalEmbedded`); read with the Settings' list of clients, under its key.
 */
function useVisits(): ReadonlyMap<string, string> {
  const list = usePortalClientsQuery();
  return new Map((list.data?.clients ?? []).flatMap((c) => (c.visitedAt ? [[c.client, c.visitedAt] as const] : [])));
}

/**
 * The clients, a glass card each: its mark (logo, the photo of a group named after it, or its initials in its
 * colour), its name with how many things wait on the team (lime), one line of how its work is (approved, waiting on
 * the client, in adjustment, being made) and when it last opened its link, and the ring of what it approved. The
 * order is the full overview's: who waits on the team first, then the busiest, a client with nothing open last.
 */
function Clients({
  clients,
  names,
  entries,
  query,
}: {
  clients: PortalClientSummary[];
  names: string[];
  entries: PortalPipelineEntry[];
  query: string;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const colors = usePortalClientColors();
  const logos = usePortalClientLogos();
  const channels = useChannels(org.id).data ?? [];
  const visits = useVisits();
  const rows = pipelineClients(names, entries).filter(
    (row) => !query || fold(portalClientName(row.client)).includes(fold(query)),
  );
  if (rows.length === 0) return <EmptyState size="panel" icon="search" title={t("portalHome.noMatch", { query })} />;
  return (
    <section className="ph-part" aria-label={t("portalHome.clients")}>
      <ul className="ph-grid">
        {rows.map(({ client, entries: own }) => {
          const name = portalClientName(client);
          const ring = clientRing(own);
          const count = (stage: PortalPipelineEntry["stage"]) =>
            pipelineSteps(own).find((s) => s.stage === stage)?.count ?? 0;
          const approved = count("approved") + count("scheduled");
          const waiting = count("approval");
          const adjusting = count("adjusting");
          const making = count("todo") + count("doing");
          const waits = own.filter((e) => pipelineFocusHas("you", e)).length;
          const visit = visits.get(client);
          const line = [
            clients.find((c) => c.client === client)?.madeAs === "project" && t("portalHome.project"),
            approved > 0 && t("portalHome.approved", { count: approved }),
            waiting > 0 && t("portalHome.waiting", { count: waiting }),
            adjusting > 0 && t("portalHome.adjusting", { count: adjusting }),
            visit && visitText(t, i18n.language, visit),
            // Last, as the least useful: a phone's one line leaves it off first (portal-home.css).
            making > 0 && t("portalHome.making", { count: making }),
          ].filter(Boolean);
          // A group named after the client lends it its photo, as on the full overview.
          const photo = channels.find(
            (c) => c.icon && [client, name.toLowerCase()].includes(c.name.toLowerCase()),
          )?.icon;
          return (
            <li key={client}>
              <Link
                className="ph-client vd-card"
                to="/org/$orgId/portal"
                params={{ orgId: org.id }}
                search={{ client }}
                data-idle={own.length === 0 || undefined}
                data-client-color={colors.get(client)}
              >
                <ClientMark
                  client={client}
                  logo={logos.get(client)}
                  photo={photo}
                  color={colors.get(client)}
                  size={46}
                />
                <span className="ph-client__text">
                  <span className="ph-client__head">
                    <b className="ph-client__name" title={name}>
                      {name}
                    </b>
                    {waits > 0 && (
                      <span className="vd-count ph-client__badge" title={t("portalHome.waits", { count: waits })}>
                        <span aria-hidden="true">{waits}</span>
                        <span className="ac-visually-hidden">{t("portalHome.waits", { count: waits })}</span>
                      </span>
                    )}
                  </span>
                  <small className="ph-client__line">
                    {line.length > 0
                      ? // Each fact whole on its line: a narrow card breaks between them, never inside one.
                        // The space between them is outside the facts: the only place a line may break.
                        line.map((fact, i) => (
                          <Fragment key={String(fact)}>
                            {i > 0 && " "}
                            <span className="ph-client__fact">
                              {i > 0 && "· "}
                              {fact}
                            </span>
                          </Fragment>
                        ))
                      : t("portalHome.nothingOpen")}
                  </small>
                </span>
                {ring && <PortalRing pct={ring.pct} className="ph-ring" />}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * A client's reply: the post's picture (a card's first file when it is one, else the client's mark), the client's
 * words as a quote (outside text: plain words), the client, the post and when, and "Responder", which opens the work
 * where the team answers it (its card on the schedule, or the client's board for a post with no card).
 */
function Reply({ entry }: { entry: PortalPipelineEntry }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const phone = useMediaQuery(COMPACT_QUERY);
  const client = portalClientName(entry.client);
  const colors = usePortalClientColors();
  const logos = usePortalClientLogos();
  const at = replyTime(entry);
  const when = at > 0 ? relativeTime(t, i18n.language, new Date(at).toISOString()) : null;
  return (
    <div className="ph-reply vd-card">
      <span className="ph-reply__pic">
        {entry.file && previewKindOfName(entry.file.name) === "image" ? (
          <Picture id={entry.file.id} />
        ) : entry.picture && api.portal?.pictureUrl ? (
          // A post sent with no card: its own picture at the portal.
          <img src={api.portal.pictureUrl(org.id, entry.picture)} alt="" />
        ) : (
          <ClientMark client={entry.client} logo={logos.get(entry.client)} color={colors.get(entry.client)} size={46} />
        )}
      </span>
      <span className="ph-reply__text">
        <q className="ph-reply__quote">{entry.note}</q>
        {/* One line: the client's name gives way first (on a phone, its first word), then the post's title; when it
            was stays whole. */}
        <small className="ph-reply__line">
          <span
            className="ph-reply__who"
            title={client}
          >{`${phone ? (client.split(/\s+/)[0] ?? client) : client} · `}</span>
          <span className="ph-reply__what">{entry.title}</span>
          {when && <span className="ph-reply__when">{` · ${when}`}</span>}
        </small>
      </span>
      <Link
        className="vd-btn ph-reply__go"
        to="/org/$orgId/portal"
        params={{ orgId: org.id }}
        search={entrySearch(entry)}
        aria-label={t("portalHome.replyTo", { title: entry.title })}
      >
        {t("portalHome.reply")}
      </Link>
    </div>
  );
}

/** A post's picture from the Drive, small; nothing while it loads or when it can't show (the tile keeps its size). */
function Picture({ id }: { id: string }) {
  const { org } = useOrg();
  const detail = useArtifact(org.id, id).data;
  const content = detail?.content.kind === "file" ? detail.content : null;
  const { url } = usePreviewUrl(id, detail?.shownVersion ?? 0, content?.contentType ?? "", Boolean(content));
  // Beside the client's words and the post's title: the picture is decoration.
  return url ? <img src={url} alt="" /> : <Icon name="image" size={18} />;
}

/** A scheduled post: its client's mark, its title, the client and the day it goes out, and a way to it. */
function Scheduled({ entry }: { entry: PortalPipelineEntry }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const colors = usePortalClientColors();
  const logos = usePortalClientLogos();
  const when = portalWhen(i18n.language, entry.postOn);
  return (
    <Link
      className="ph-reply ph-reply--scheduled vd-card"
      to="/org/$orgId/portal"
      params={{ orgId: org.id }}
      search={entrySearch(entry)}
    >
      <span className="ph-reply__pic">
        <ClientMark client={entry.client} logo={logos.get(entry.client)} color={colors.get(entry.client)} size={46} />
      </span>
      <span className="ph-reply__text">
        <b className="ph-reply__title">{entry.title}</b>
        <small className="ph-reply__line">
          {[portalClientName(entry.client), t(`portal.types.${entry.type}`), when && t("portalHome.goesOut", { when })]
            .filter(Boolean)
            .join(" · ")}
        </small>
      </span>
      <Icon name="chevronRight" size={16} />
    </Link>
  );
}
