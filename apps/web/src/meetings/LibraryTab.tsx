import type { MeetingLibraryItem, MeetingSessionItem } from "@talos/client";
import { useApi } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Chip, EmptyState, Icon, SearchField, Segmented, Skeleton, Toolbar } from "@talos/ui";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useDeferredValue, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { dateTime, type MeetingFocus, minutesLabel, msStamp, PLATFORM_NAMES, sessionStatusName } from "./hub-format";
import { SummaryPanel } from "./SummaryPanel";

type PlatformFilter = "all" | "google_meet" | "microsoft_teams";

/**
 * Transcrições & Atas (docs/adr/doug-0127-meetings-hub.md): every meeting the bot was in, in the conversations the
 * person reads, searched by title, people or what was said; one opens its transcript beside the list. A `focus` from
 * Insights (a citation, a decision) opens its meeting at that line, even one older than the list shows.
 */
export function LibraryTab({ focus = null }: { focus?: MeetingFocus | null }) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const { org } = useOrg();
  const [q, setQ] = useState("");
  const [platform, setPlatform] = useState<PlatformFilter>("all");
  const [openId, setOpenId] = useState<string | null>(focus?.sessionId ?? null);
  const [target, setTarget] = useState<MeetingFocus | null>(focus);
  useEffect(() => {
    if (!focus) return;
    setOpenId(focus.sessionId);
    setTarget(focus);
  }, [focus]);
  const search = useDeferredValue(q.trim());

  const query = useQuery({
    queryKey: ["meetings", org.id, "library", search, platform],
    enabled: Boolean(api.meetings?.library),
    queryFn: () =>
      api.meetings!.library!(org.id, {
        q: search || undefined,
        platform: platform === "all" ? undefined : platform,
        limit: 100,
      }),
    placeholderData: keepPreviousData,
  });
  const sessions = query.data?.sessions ?? [];
  const open = sessions.find((s) => s.id === openId) ?? null;
  const close = () => {
    setOpenId(null);
    setTarget(null);
  };

  return (
    <div className="mh-library" data-open={openId ? "" : undefined}>
      <div className="mh-library__list">
        <Toolbar
          label={t("meetings.hub.library.filter")}
          search={
            <SearchField
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onClear={() => setQ("")}
              clearLabel={t("meetings.hub.library.clearSearch")}
              placeholder={t("meetings.hub.library.searchPlaceholder")}
              aria-label={t("meetings.hub.library.searchLabel")}
            />
          }
        >
          <Segmented
            size="sm"
            label={t("meetings.hub.library.platform")}
            value={platform}
            onValueChange={setPlatform}
            options={[
              { value: "all", label: t("meetings.hub.library.all") },
              { value: "google_meet", label: "Meet" },
              { value: "microsoft_teams", label: "Teams" },
            ]}
          />
        </Toolbar>
        {query.isPending ? (
          <Skeleton height={120} />
        ) : query.isError ? (
          <EmptyState size="panel" title={t("meetings.hub.loadFailed")}>
            {errorText(t, query.error)}
          </EmptyState>
        ) : sessions.length === 0 ? (
          search || platform !== "all" ? (
            <EmptyState
              size="panel"
              title={t("meetings.hub.library.nothingFound")}
              actions={
                <Button
                  onClick={() => {
                    setQ("");
                    setPlatform("all");
                  }}
                >
                  {t("meetings.hub.library.clearFilters")}
                </Button>
              }
            />
          ) : (
            <EmptyState size="page" agent title={t("meetings.hub.library.emptyTitle")}>
              {t("meetings.hub.library.emptyBody")}
            </EmptyState>
          )
        ) : (
          <ul className="mh-list">
            {sessions.map((s) => (
              <li key={s.id}>
                <button
                  type="button"
                  className="mh-session"
                  aria-current={s.id === openId ? "true" : undefined}
                  onClick={() => {
                    setTarget(null);
                    setOpenId(s.id === openId ? null : s.id);
                  }}
                >
                  <span className="mh-session__title">{s.title || s.urlLabel}</span>
                  <span className="mh-meeting__meta">
                    <span>{dateTime(s.startedAt ?? s.createdAt, i18n.language)}</span>
                    <span>{PLATFORM_NAMES[s.platform]}</span>
                    {s.durationSeconds > 0 && <span>{minutesLabel(s.durationSeconds)}</span>}
                    <span>{t("meetings.hub.library.lines", { count: s.segmentCount })}</span>
                    <span>{sessionStatusName(t, s.status)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {openId && (
        <SessionDetail
          key={openId}
          sessionId={openId}
          item={open}
          focus={target?.sessionId === openId ? target : null}
          onClose={close}
        />
      )}
    </div>
  );
}

/** What the header needs, from the list's row or, for a meeting the list doesn't show, from the session itself. */
function headerOf(item: MeetingLibraryItem | null, session: MeetingSessionItem | undefined) {
  const from = item ?? session;
  if (!from) return null;
  return {
    title: from.title || from.urlLabel,
    urlLabel: from.urlLabel,
    platform: from.platform,
    status: from.status,
    durationSeconds: from.durationSeconds,
    startedAt: from.startedAt ?? from.createdAt,
    transcriptArtifactId: from.transcriptArtifactId,
    participants: from.participants,
  };
}

function SessionDetail({
  sessionId,
  item,
  focus,
  onClose,
}: {
  sessionId: string;
  item: MeetingLibraryItem | null;
  focus: MeetingFocus | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const { org } = useOrg();
  const [find, setFind] = useState("");
  const detail = useQuery({
    queryKey: ["meetings", org.id, "session", sessionId],
    queryFn: () => api.meetings!.get(org.id, sessionId, 200),
    refetchInterval: (q) =>
      ["ended", "interrupted", "failed"].includes(q.state.data?.status ?? item?.status ?? "ended") ? false : 8_000,
  });
  const head = headerOf(item, detail.data);
  const live = head ? !["ended", "interrupted", "failed"].includes(head.status) : false;
  const needle = find.trim().toLowerCase();
  const segments = (detail.data?.recentSegments ?? []).filter(
    (s) => !needle || s.text.toLowerCase().includes(needle) || s.speakerName.toLowerCase().includes(needle),
  );
  // The line a citation points at: scrolled to the middle of the transcript and marked. One older than the last 200
  // lines loaded shows as a quote above the transcript instead.
  const listRef = useRef<HTMLOListElement>(null);
  const focusShown = focus?.seq != null && segments.some((s) => s.seq === focus.seq);
  useEffect(() => {
    if (!focusShown || focus?.seq == null) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-seq="${focus.seq}"]`);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [focusShown, focus?.seq]);

  if (!head) {
    return (
      <aside className="mh-detail" aria-label={t("meetings.hub.library.meeting")}>
        <header className="mh-detail__head">
          <span />
          <Button
            size="sm"
            variant="ghost"
            icon="close"
            aria-label={t("meetings.hub.library.closeTranscript")}
            onClick={onClose}
          />
        </header>
        {detail.isError ? <p className="mh-error">{errorText(t, detail.error)}</p> : <Skeleton height={120} />}
      </aside>
    );
  }

  return (
    <aside className="mh-detail" aria-label={head.title}>
      <header className="mh-detail__head">
        <div>
          <h2 className="mh-detail__title">{head.title}</h2>
          <div className="mh-meeting__meta">
            <span>{dateTime(head.startedAt, i18n.language)}</span>
            <span>{PLATFORM_NAMES[head.platform]}</span>
            <span>{head.urlLabel}</span>
            {head.durationSeconds > 0 && <span>{minutesLabel(head.durationSeconds)}</span>}
          </div>
        </div>
        <Button
          size="sm"
          variant="ghost"
          icon="close"
          aria-label={t("meetings.hub.library.closeTranscript")}
          onClick={onClose}
        />
      </header>
      <div className="mh-detail__facts">
        <Chip icon={live ? "sound" : "check"} tone={live ? "info" : "neutral"}>
          {sessionStatusName(t, head.status)}
        </Chip>
        {head.transcriptArtifactId && (
          <Link
            to="/org/$orgId/drive/$fileId"
            params={{ orgId: org.id, fileId: head.transcriptArtifactId }}
            className="mh-detail__drive"
          >
            <Icon name="drive" />
            {t("meetings.hub.library.drive")}
          </Link>
        )}
      </div>
      {head.participants.length > 0 && (
        <p className="mh-detail__people">
          <strong>{t("meetings.hub.library.participants")}</strong> {head.participants.map((p) => p.name).join(", ")}
        </p>
      )}
      {!live && detail.data && <SummaryPanel key={detail.data.id} session={detail.data} />}
      {focus && !focusShown && (
        <blockquote className="mh-quote">
          <span className="mh-meeting__meta">
            {focus.seq != null && <span>{t("meetings.hub.library.excerpt", { seq: focus.seq })}</span>}
            {focus.speakerName && <span>{focus.speakerName}</span>}
          </span>
          {focus.excerpt}
        </blockquote>
      )}
      <SearchField
        size="sm"
        value={find}
        onChange={(e) => setFind(e.target.value)}
        onClear={() => setFind("")}
        clearLabel={t("meetings.hub.library.clearSearch")}
        placeholder={t("meetings.hub.library.find")}
        aria-label={t("meetings.hub.library.find")}
      />
      {detail.isPending ? (
        <Skeleton height={120} />
      ) : detail.isError ? (
        <p className="mh-error">{errorText(t, detail.error)}</p>
      ) : segments.length === 0 ? (
        <p className="mh-muted">{needle ? t("meetings.hub.library.noMatch") : t("meetings.hub.library.noLines")}</p>
      ) : (
        <ol className="mh-transcript" ref={listRef}>
          {segments.map((s) => (
            <li
              key={s.id}
              className="mh-seg"
              data-kind={s.kind}
              data-seq={s.seq}
              data-focus={focus?.seq === s.seq ? "" : undefined}
            >
              <span className="mh-seg__at">{msStamp(s.startMs)}</span>
              <span className="mh-seg__who">{s.speakerName || t("meetings.hub.library.system")}</span>
              <span className="mh-seg__text">{s.text}</span>
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
