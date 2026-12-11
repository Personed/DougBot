import {
  useAddReviewNote,
  useDecideVideoReview,
  useVideoReview,
  useVideoReviews,
  type VideoReview,
  type VideoReviewNote,
  type VideoReviewSummary,
} from "@talos/client";
import { agentGrammar } from "@talos/client/lib/grammar";
import { shownName } from "@talos/client/lib/shown-name";
import { Button, EmptyState, Icon, PageHeader, Spinner, Textarea } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { type KeyboardEvent, type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { AgentAvatar, PersonAvatar } from "@/components/AgentAvatar";
import { ErrorState } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { openPalette } from "@/components/shell-events";
import { SendWorkDialog } from "@/components/video-review/SendWork";
import { type ReviewWords, useReviewWords } from "@/components/video-review/words";
import { useToast } from "@/lib/toast";
import "@/components/video-review/timeline-studio.css";
import "./review-home.css";

/*
 * Revisão as the approved mock (docs/adr/doug-0055-redesign-vidro.md): the first piece waiting for this person, large,
 * with its comments pinned on the timeline, then Aprovar and Comentar no vídeo; the rest waiting beside it on a desktop
 * (under it on a phone). The chips filter by where the work stands; "Todos" opens the full list (`?view=list`), and
 * "Abrir a revisão completa" the editor's page with its keys, versions and voice notes. Everything here is the review
 * API the full page reads and writes: no state of its own.
 */

type Show = "todo" | "changes" | "approved";
const SHOWS: Show[] = ["todo", "changes", "approved"];

/** Whether a row belongs under a chip: "Para ver" leaves out what the person sent themselves (they don't review it). */
export function shownUnder(r: VideoReviewSummary, show: Show, meId: string) {
  if (show === "todo") return r.status === "in_review" && r.sender?.id !== meId;
  if (show === "changes") return r.status === "changes";
  return r.status === "approved";
}

/** `48000` → `0:48`: the mock's short clock (the full page keeps frames). */
export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Who made it, as the list reads it: the agent in display case, or the person who sent it. */
const makerName = (r: VideoReviewSummary) => (r.agent ? shownName(r.agent.name) : (r.sender?.name ?? ""));

export function ReviewHome() {
  const { org, me } = useOrg();
  const { t } = useTranslation();
  const w = useReviewWords();
  const reviews = useVideoReviews(org.id);
  const all = reviews.data ?? [];
  const [show, setShow] = useState<Show>("todo");
  const [picked, setPicked] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const rows = useMemo(() => all.filter((r) => shownUnder(r, show, me.user.id)), [all, show, me.user.id]);
  const waiting = useMemo(() => all.filter((r) => shownUnder(r, "todo", me.user.id)).length, [all, me.user.id]);
  // The one picked while it is still under the chip, else the first: deciding one brings the next.
  const current = rows.find((r) => r.id === picked) ?? rows[0] ?? null;
  const others = rows.filter((r) => r.id !== current?.id);
  const label = (s: Show) =>
    s === "todo" && waiting > 0 ? t("reviewHome.todoCount", { count: waiting }) : t(`reviewHome.${s}`);

  return (
    <div className="page page--full rh">
      <PageHeader
        title={w.title}
        actions={
          <>
            <button type="button" className="rh__send vd-pill" onClick={() => setSending(true)}>
              <Icon name="upload" size={14} />
              <span className="rh__send-label">{w.team.send}</span>
            </button>
            {/* The phone's small search beside the title, at the row's end (phone.html?s=rev); hidden on a wide
                window, where the sidebar has its own. */}
            <button
              type="button"
              className="vd-home-search vd-pill"
              aria-label={t("places.search")}
              onClick={openPalette}
            >
              <Icon name="search" size={14} />
              <span>{t("places.searchShort")}</span>
            </button>
          </>
        }
      />
      <fieldset className="rh__chips" aria-label={t("reviewHome.chipsLabel")}>
        {SHOWS.map((s) => (
          <button
            key={s}
            type="button"
            className="rh__chip"
            aria-pressed={show === s}
            onClick={() => {
              setShow(s);
              setPicked(null);
            }}
          >
            {label(s)}
          </button>
        ))}
        <Link
          to="/org/$orgId/review"
          params={{ orgId: org.id }}
          search={{ view: "list" }}
          className="rh__chip rh__chip--all"
        >
          {t("reviewHome.all")}
        </Link>
      </fieldset>
      {sending && <SendWorkDialog onClose={() => setSending(false)} />}
      {reviews.isError && <ErrorState error={reviews.error} onRetry={() => void reviews.refetch()} />}
      {reviews.isPending && <Spinner />}
      {reviews.isSuccess && !current && (
        <EmptyState
          size="page"
          agent
          mood="deal"
          title={t(`reviewHome.empty${show === "todo" ? "Todo" : show === "changes" ? "Changes" : "Approved"}`)}
        >
          {t(`reviewHome.empty${show === "todo" ? "Todo" : show === "changes" ? "Changes" : "Approved"}Text`)}
        </EmptyState>
      )}
      {current && (
        <div className="rh__grid">
          <div className="rh__main">
            <Featured key={current.id} summary={current} w={w} />
          </div>
          {others.length > 0 && (
            <aside
              className="rh__side vd-card"
              aria-label={show === "todo" ? t("reviewHome.others") : t("reviewHome.more")}
            >
              <h2 className="rh__side-title">{show === "todo" ? t("reviewHome.others") : t("reviewHome.more")}</h2>
              <ul className="rh__rows">
                {others.map((r) => (
                  <li key={r.id}>
                    <SideRow r={r} w={w} onPick={() => setPicked(r.id)} />
                  </li>
                ))}
              </ul>
              <Link to="/org/$orgId/review" params={{ orgId: org.id }} search={{ view: "list" }} className="rh__all">
                {t("reviewHome.seeAll")}
                <Icon name="chevronRight" size={14} />
              </Link>
            </aside>
          )}
        </div>
      )}
    </div>
  );
}

function SideRow({ r, w, onPick }: { r: VideoReviewSummary; w: ReviewWords; onPick: () => void }) {
  const { org } = useOrg();
  const api = useApi();
  return (
    <button type="button" className="rh__row" onClick={onPick}>
      {r.medium === "design" && r.cover ? (
        <img className="rh__row-cover" src={api.artifacts.fileUrl(org.id, r.cover)} alt="" loading="lazy" />
      ) : r.agent ? (
        <AgentAvatar agentId={r.agent.id} size="sm" name={shownName(r.agent.name)} />
      ) : r.sender ? (
        <PersonAvatar id={r.sender.id} size="sm" name={r.sender.name} />
      ) : (
        <Icon name={r.medium === "design" ? "image" : "video"} />
      )}
      <span className="rh__row-text">
        <span className="rh__row-title">{r.title}</span>
        <span className="rh__row-meta">
          {[makerName(r), r.client, w.version(r.version), r.openNotes > 0 ? w.notesOpen(r.openNotes) : ""]
            .filter(Boolean)
            .join(" · ")}
        </span>
      </span>
    </button>
  );
}

/** The piece in front: its picture, the timeline with its comments and what the person can do about it. */
function Featured({ summary, w }: { summary: VideoReviewSummary; w: ReviewWords }) {
  const { org } = useOrg();
  const review = useVideoReview(org.id, summary.id);
  if (review.isError) return <ErrorState error={review.error} onRetry={() => void review.refetch()} />;
  if (!review.data)
    return (
      <div className="rh-player rh-player--wait" aria-busy="true">
        <Spinner />
      </div>
    );
  return <FeaturedBody review={review.data} w={w} />;
}

/**
 * The comments shown: this version's, then the last version's that went to the maker (the mock's "resolvido pela
 * Sony ✓": the new version answers them), in the video's order, numbered as their pins.
 */
export function shownNotes(review: VideoReview): VideoReviewNote[] {
  const now = review.notes.filter((n) => n.version === review.version);
  const before = review.notes.filter((n) => n.version === review.version - 1 && n.sent);
  const at = (n: VideoReviewNote) => n.atMs ?? n.page ?? Number.POSITIVE_INFINITY;
  return [...now, ...before].sort((a, b) => at(a) - at(b));
}

/**
 * Where this person stopped watching a version, kept in this browser (a convenience: nothing anyone else sees): the
 * piece opens there again and the timeline's lime shows how far they got, as the mock's. Seconds, per version.
 */
const watchedKey = (reviewId: string, version: number) => `agentes.review.watched.${reviewId}.${version}`;
export function watchedAt(reviewId: string, version: number): number {
  try {
    const ms = Number(localStorage.getItem(watchedKey(reviewId, version)));
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  } catch {
    return 0;
  }
}
function keepWatched(reviewId: string, version: number, ms: number) {
  try {
    if (ms > 0) localStorage.setItem(watchedKey(reviewId, version), String(Math.round(ms)));
    else localStorage.removeItem(watchedKey(reviewId, version));
  } catch {
    // No storage here (a private window): the piece opens at its start, as before.
  }
}

function FeaturedBody({ review, w }: { review: VideoReview; w: ReviewWords }) {
  const { org, me } = useOrg();
  const api = useApi();
  const toast = useToast();
  const { t } = useTranslation();
  const video = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [portrait, setPortrait] = useState(false);
  const [nowMs, setNowMs] = useState(() => watchedAt(review.id, review.version));
  const [duration, setDuration] = useState(0);
  const [draft, setDraft] = useState<{ atMs: number | null } | null>(null);
  const [text, setText] = useState("");
  const addNote = useAddReviewNote(org.id, review.id);
  const decide = useDecideVideoReview(org.id, review.id);
  const design = review.medium === "design";
  const latest = review.versions.find((v) => v.version === review.version) ?? review.versions.at(-1);
  const notes = shownNotes(review);
  const unsent = review.notes.filter((n) => n.version === review.version && !n.sent).length;
  const maker = review.agent ?? review.sender ?? null;
  const makerShown = review.agent ? shownName(review.agent.name) : (review.sender?.name ?? "");
  const open = review.status === "in_review";
  const failed = () => toast.show(w.failed, "error");
  // Until the video says how long it is, the comments' own times stand in, so the pins have a place.
  const span = Math.max(duration, ...notes.map((n) => (n.endMs ?? n.atMs ?? 0) + 1000));

  // Playing, a fast clock for the timeline's lime (`timeupdate` comes only four times a second).
  useEffect(() => {
    const v = video.current;
    if (!playing || !v) return;
    let frame = 0;
    const tick = () => {
      setNowMs(Math.round(v.currentTime * 1000));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  const toggle = useCallback(() => {
    const v = video.current;
    if (!v) return;
    if (v.paused) void v.play()?.catch(() => {});
    else v.pause();
  }, []);
  const seek = useCallback(
    (ms: number) => {
      const to = Math.min(Math.max(0, ms), span);
      const v = video.current;
      if (v) v.currentTime = to / 1000;
      setNowMs(Math.round(to));
    },
    [span],
  );

  const startComment = () => {
    video.current?.pause();
    setDraft({ atMs: design ? null : Math.round((video.current?.currentTime ?? nowMs / 1000) * 1000) });
  };
  const closeDraft = () => {
    setDraft(null);
    setText("");
  };
  const save = () => {
    const body = text.trim();
    if (!draft || !body) return;
    addNote.mutate({ version: review.version, atMs: draft.atMs, body }, { onSuccess: closeDraft, onError: failed });
  };
  const decideAs = (decision: "approve" | "changes") => decide.mutate({ decision }, { onError: failed });

  const who = (n: VideoReviewNote) => {
    const name = n.author?.id === me.user.id ? t("reviewHome.you") : (n.author?.name ?? "");
    const said = n.fromClient
      ? w.editor.fromPortal
      : n.sent && n.version < review.version && makerShown
        ? t("reviewHome.resolvedBy", agentGrammar(makerShown))
        : n.sent && makerShown
          ? t("reviewHome.sentTo", agentGrammar(makerShown))
          : n.voice
            ? w.voice
            : "";
    return [name, said].filter(Boolean).join(" · ");
  };
  const where = (n: VideoReviewNote) =>
    n.atMs !== null
      ? clock(n.atMs)
      : n.page !== null
        ? t("reviewHome.slide", { n: n.page })
        : design
          ? w.design.whole
          : w.whole;
  const timed = notes.filter((n) => n.atMs !== null);

  const fullLink = (
    <Link to="/org/$orgId/review/$reviewId" params={{ orgId: org.id, reviewId: review.id }} className="rh-more__link">
      {design ? t("reviewHome.openPiece") : t("reviewHome.openFull")}
      <Icon name="chevronRight" size={14} />
    </Link>
  );
  // A video also opens straight on the editor's timeline (docs/adr/doug-0136-sony-video-studio-and-encrypted-craft.md).
  const full = design ? (
    fullLink
  ) : (
    <span className="vr-tl-links">
      {fullLink}
      <Link
        to="/org/$orgId/review/$reviewId"
        params={{ orgId: org.id, reviewId: review.id }}
        search={{ tab: "timeline" }}
        className="rh-more__link"
      >
        {w.timeline.tabs.timeline}
        <Icon name="chevronRight" size={14} />
      </Link>
    </span>
  );

  return (
    <section className="rh-feature" aria-label={review.title}>
      <div
        className="rh-player"
        data-playing={playing || undefined}
        data-design={design || undefined}
        data-portrait={portrait || undefined}
      >
        {design ? (
          review.cover || latest?.pages[0] ? (
            <img
              className="rh-player__media"
              src={api.artifacts.fileUrl(org.id, review.cover ?? latest?.pages[0] ?? "")}
              alt=""
            />
          ) : null
        ) : (
          latest && (
            // biome-ignore lint/a11y/useMediaCaption: a cut in review has no captions yet; its comments say what is in it.
            <video
              ref={video}
              className="rh-player__media"
              src={
                api.videoReviews?.videoUrl(org.id, review.id, latest.version, { original: false }) ??
                api.artifacts.fileUrl(org.id, latest.artifactId)
              }
              playsInline
              preload="metadata"
              onClick={toggle}
              onLoadedMetadata={(e) => {
                setDuration(e.currentTarget.duration * 1000 || 0);
                // Back where this person stopped (`watchedAt`), unless that was its end.
                const back = watchedAt(review.id, review.version);
                if (back > 0 && back < e.currentTarget.duration * 1000 - 500) e.currentTarget.currentTime = back / 1000;
                // A cut taller than wide (a reel) gets a frame of its own shape, never pillarboxed in a 16:9 box.
                setPortrait(e.currentTarget.videoHeight > e.currentTarget.videoWidth);
              }}
              onPlay={() => setPlaying(true)}
              onPause={(e) => {
                setPlaying(false);
                setNowMs(Math.round(e.currentTarget.currentTime * 1000));
                keepWatched(review.id, review.version, e.currentTarget.currentTime * 1000);
              }}
              onEnded={() => {
                setPlaying(false);
                keepWatched(review.id, review.version, 0);
              }}
              onSeeked={(e) => setNowMs(Math.round(e.currentTarget.currentTime * 1000))}
            />
          )
        )}
        {!design && (
          <button type="button" className="rh-player__play" aria-label={playing ? w.pause : w.play} onClick={toggle}>
            <Icon name={playing ? "pause" : "play"} size={20} />
          </button>
        )}
        <div className="rh-player__caption">
          {/* The title opens the full review too (on a phone it is the way there: phone.html has no link under it). */}
          <Link
            to="/org/$orgId/review/$reviewId"
            params={{ orgId: org.id, reviewId: review.id }}
            className="rh-player__title"
          >
            {/* The dot stays with the title: a narrow frame breaks before the version, never before the dot. */}
            {review.title}
            {"\u00a0· "}
            {t("reviewHome.version", { n: review.version })}
          </Link>
          <span>{[makerShown, review.client, duration > 0 ? clock(duration) : ""].filter(Boolean).join(" · ")}</span>
        </div>
      </div>

      {!design && <Timeline nowMs={nowMs} span={span} notes={timed} all={notes} onSeek={seek} w={w} />}

      <div className="rh-notes vd-card">
        {notes.length === 0 ? (
          <p className="rh-notes__none">{open ? t("reviewHome.noComments") : t("reviewHome.noCommentsClosed")}</p>
        ) : (
          <ul className="rh-notes__list" aria-label={t("reviewHome.comments")}>
            {notes.map((n) => (
              <li key={n.id} className="rh-note" data-resolved={(n.sent && n.version < review.version) || undefined}>
                {n.atMs !== null && !design ? (
                  <button
                    type="button"
                    className="rh-tc"
                    onClick={() => {
                      video.current?.pause();
                      seek(n.atMs ?? 0);
                    }}
                  >
                    {where(n)}
                  </button>
                ) : (
                  <span className="rh-tc rh-tc--whole">{where(n)}</span>
                )}
                <span className="rh-note__text">
                  <span className="rh-note__body">{n.body || (n.kind ? w.kinds[n.kind] : "")}</span>
                  <small>{who(n)}</small>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {draft && (
        <div className="rh-draft vd-card">
          <span className="rh-tc">{draft.atMs !== null ? clock(draft.atMs) : design ? w.design.whole : w.whole}</span>
          <Textarea
            autoFocus
            rows={2}
            value={text}
            aria-label={
              draft.atMs !== null ? t("reviewHome.commentAt", { time: clock(draft.atMs) }) : t("reviewHome.comment")
            }
            placeholder={t("reviewHome.commentPlaceholder")}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                save();
              }
              if (e.key === "Escape") closeDraft();
            }}
          />
          <div className="rh-draft__acts">
            <Button size="sm" variant="ghost" onClick={closeDraft}>
              {w.cancel}
            </Button>
            <Button size="sm" variant="primary" disabled={!text.trim()} loading={addNote.isPending} onClick={save}>
              {w.save}
            </Button>
          </div>
        </div>
      )}

      {open ? (
        <>
          {!maker && <p className="rh-more__line">{w.agentGone}</p>}
          <div className="rh-acts">
            <Button
              variant="primary"
              className="rh-act rh-act--go"
              disabled={!maker}
              loading={decide.isPending && decide.variables?.decision === "approve"}
              onClick={() => decideAs("approve")}
            >
              {w.approve}
            </Button>
            <Button variant="default" className="rh-act" disabled={!!draft} onClick={startComment}>
              {design ? w.design.comment : t("reviewHome.comment")}
            </Button>
          </div>
          <div className="rh-more">
            {unsent > 0 && maker && (
              <Button
                size="sm"
                variant="ghost"
                icon="edit"
                loading={decide.isPending && decide.variables?.decision === "changes"}
                onClick={() => decideAs("changes")}
              >
                {t("reviewHome.askChanges", { count: unsent })}
              </Button>
            )}
            {full}
          </div>
        </>
      ) : (
        <div className="rh-more">
          <span className="rh-more__line">
            {review.status === "changes"
              ? review.sender
                ? w.editor.waitingNext(review.sender.name, review.version + 1)
                : w.waitingNext(review.version + 1)
              : review.decidedBy
                ? w.approvedBy(review.decidedBy.name)
                : w.status.approved}
          </span>
          {full}
        </div>
      )}
    </section>
  );
}

/** Under the picture: the lime up to where it plays, each timed comment as a numbered pin; a press seeks. */
function Timeline({
  nowMs,
  span,
  notes,
  all,
  onSeek,
  w,
}: {
  nowMs: number;
  span: number;
  notes: VideoReviewNote[];
  all: VideoReviewNote[];
  onSeek: (ms: number) => void;
  w: ReviewWords;
}) {
  const { t } = useTranslation();
  const bar = useRef<HTMLDivElement>(null);
  const pct = (ms: number) => `${span > 0 ? Math.min(100, Math.max(0, (ms / span) * 100)) : 0}%`;
  const msAt = (clientX: number) => {
    const box = bar.current?.getBoundingClientRect();
    if (!box || box.width === 0) return 0;
    return Math.round(Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * span);
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    onSeek(msAt(e.clientX));
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) onSeek(msAt(e.clientX));
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      onSeek(nowMs + (e.key === "ArrowLeft" ? -1000 : 1000));
    }
  };
  return (
    <div className="rh-tl">
      <div
        ref={bar}
        className="rh-tl__bar"
        role="slider"
        tabIndex={0}
        aria-label={w.scrub}
        aria-valuemin={0}
        aria-valuemax={Math.round(span)}
        aria-valuenow={Math.round(nowMs)}
        aria-valuetext={clock(nowMs)}
        onPointerDown={down}
        onPointerMove={move}
        onKeyDown={key}
      >
        <span className="rh-tl__line" />
        <span className="rh-tl__done" style={{ width: pct(nowMs) }} />
      </div>
      <ul className="rh-tl__pins" aria-label={t("reviewHome.pins")}>
        {notes.map((n) => {
          const number = all.indexOf(n) + 1;
          return (
            <li key={n.id} style={{ insetInlineStart: pct(n.atMs ?? 0) }}>
              <button
                type="button"
                className="rh-pin"
                aria-label={t("reviewHome.pin", { n: number, time: clock(n.atMs ?? 0) })}
                onClick={() => onSeek(n.atMs ?? 0)}
              >
                {number}
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
