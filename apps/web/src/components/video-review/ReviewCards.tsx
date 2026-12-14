import {
  type Message,
  reviewLinksIn,
  useDecideVideoReview,
  useVideoReviewOnce,
  useVideoReviews,
  type VideoReviewSummary,
} from "@talos/client";
import { feedAspect, postActions, postProfile, showsAsPost } from "@talos/client/lib/instagram-post";
import { Button, Chip, type ChipTone, Icon } from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useApi } from "@/api/context";
import { IgActions, IgAvatar, IgCaption, IgHead } from "@/components/instagram/InstagramPost";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { type ReviewWords, useReviewWords } from "./words";
import "./review-cards.css";

/*
 * A video in review where it was talked about (docs/adr/doug-0007-video-review.md): under a message that links to a
 * review (the agent posts the link `send_for_review` answers) or that decided one (`meta.videoReview`), a card with
 * the video's first frame (or a piece's cover, both as light copies), its version and state, and "Revisar", which opens the Revisor in the app.
 * A design piece shows as the Instagram post it becomes (`DesignPost`): wherever its link is posted, a group, or another
 * agent passing on what the designer made, everyone sees the piece itself.
 */

const TONE: Record<VideoReviewSummary["status"], ChipTone> = {
  in_review: "waiting",
  changes: "neutral",
  approved: "done",
  archived: "neutral",
};
const ICON = { in_review: "eye", changes: "edit", approved: "check", archived: "archiveBox" } as const;

/** The reviews a message points at, each once. */
export function reviewIdsOf(message: Pick<Message, "body" | "meta">, orgId: string): string[] {
  const ids = reviewLinksIn(message.body ?? "")
    .filter((r) => r.orgId === orgId)
    .map((r) => r.reviewId);
  const decided = (message.meta as { videoReview?: { id?: unknown } } | null | undefined)?.videoReview?.id;
  if (typeof decided === "string" && !ids.includes(decided)) ids.push(decided);
  return ids;
}

export function ReviewCards({ message }: { message: Pick<Message, "body" | "meta"> }) {
  const { org } = useOrg();
  const ids = reviewIdsOf(message, org.id);
  // One read for every card on the page: the list, shared with the dock's count.
  const reviews = useVideoReviews(ids.length > 0 ? org.id : "");
  const w = useReviewWords();
  const found = ids.flatMap((id) => reviews.data?.find((r) => r.id === id) ?? []);
  if (found.length === 0) return null;
  return (
    <div className="vr-cards">
      {found.map((r) =>
        showsAsPost(r) ? <DesignPost key={r.id} review={r} w={w} /> : <ReviewCard key={r.id} review={r} w={w} />,
      )}
    </div>
  );
}

function ReviewCard({ review, w }: { review: VideoReviewSummary; w: ReviewWords }) {
  const api = useApi();
  const { org } = useOrg();
  const meta = [review.client, w.version(review.version), review.openNotes > 0 ? w.notesOpen(review.openNotes) : ""]
    .filter(Boolean)
    .join(" · ");
  const design = review.medium === "design";
  return (
    <Link
      to="/org/$orgId/review/$reviewId"
      params={{ orgId: org.id, reviewId: review.id }}
      className="vr-card"
      aria-label={`${design ? w.design.open : w.openVideo}: ${review.title}`}
      data-medium={review.medium}
    >
      <span className="vr-card__poster" aria-hidden="true">
        {design ? (
          review.cover ? (
            // The cover's light copy, kept by the browser: never the original (`file` is uncached, megabytes).
            <img
              src={
                api.videoReviews?.pageUrl?.(org.id, review.id, review.coverVersion ?? review.version, 1, { w: 320 }) ??
                api.artifacts.pictureUrl(org.id, review.cover, { size: "tile" })
              }
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
            />
          ) : null
        ) : review.artifactId ? (
          // The video's first frame the server already cut (`thumb`), not a <video> reading the file to find one.
          <img
            src={api.artifacts.pictureUrl(org.id, review.artifactId, { size: "thumb" })}
            alt=""
            loading="lazy"
            decoding="async"
            draggable={false}
            onError={(e) => {
              e.currentTarget.hidden = true;
            }}
          />
        ) : null}
        {!design && (
          <span className="vr-card__play">
            <Icon name="play" size={16} />
          </span>
        )}
      </span>
      <span className="vr-card__words">
        <span className="vr-card__kicker">{design ? w.design.card : w.card}</span>
        <span className="vr-card__title">{review.title}</span>
        {meta && <span className="vr-card__meta">{meta}</span>}
        <span className="vr-card__foot">
          <Chip tone={TONE[review.status]} icon={ICON[review.status]}>
            {w.status[review.status]}
          </Chip>
          <span className="vr-card__open">
            {design ? w.design.open : w.open}
            <Icon name="chevronRight" size={16} />
          </span>
        </span>
      </span>
    </Link>
  );
}

/**
 * A design piece as its post: the client's profile from the Gestão (else the client the agent named, else an
 * Instagram user), the slides to swipe, its caption once known; then what the team does with it. "Pedir ajuste" opens
 * it in Revisão, where notes sit on a point of a slide; "Aprovar" decides here only when nothing there waits to be
 * sent, as Revisão's own "Aprovar selecionadas" does.
 */
function DesignPost({ review, w }: { review: VideoReviewSummary; w: ReviewWords }) {
  const api = useApi();
  const { org } = useOrg();
  const navigate = useNavigate();
  const toast = useToast();
  const d = w.design;
  const strip = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState(1);
  const [aspect, setAspect] = useState(0.8);
  const count = review.pageCount ?? 0;
  const version = review.coverVersion ?? review.version;
  const { name, handle } = postProfile(review, d.igUser);
  const detail = useVideoReviewOnce(org.id, review.id, review.status !== "archived");
  const caption = detail.data?.portal?.caption ?? "";
  const decide = useDecideVideoReview(org.id, review.id);
  const can = postActions(review);
  const toReview = () =>
    void navigate({ to: "/org/$orgId/review/$reviewId", params: { orgId: org.id, reviewId: review.id } });
  const slideUrl = (n: number) =>
    api.videoReviews?.pageUrl?.(org.id, review.id, version, n, { w: 720 }) ??
    (n === 1 && review.cover ? api.artifacts.pictureUrl(org.id, review.cover, { size: "tile" }) : "");
  const go = (to: number) => {
    const el = strip.current;
    if (el?.clientWidth) el.scrollTo({ left: (to - 1) * el.clientWidth, behavior: "smooth" });
  };
  const facts = [w.version(review.version), review.openNotes > 0 ? w.notesOpen(review.openNotes) : ""]
    .filter(Boolean)
    .join(" · ");
  const named = `${review.title} V${version}`;
  const download =
    count > 1
      ? { href: api.videoReviews?.pagesZipUrl?.(org.id, review.id, version, { name: named }), file: `${named}.zip` }
      : { href: slideUrl(1).replace(/\?w=\d+$/, ""), file: `${named}.png` };
  return (
    <section className="vr-post" aria-label={d.igPost(name)} data-status={review.status}>
      <div className="ig">
        <IgHead avatar={<IgAvatar name={name} />} handle={handle} />
        <div className="ig-media" style={{ aspectRatio: String(aspect) }}>
          <div
            ref={strip}
            className="ig-strip"
            onScroll={(e) => {
              const el = e.currentTarget;
              setPage(Math.round(el.scrollLeft / Math.max(1, el.clientWidth)) + 1);
            }}
          >
            {Array.from({ length: count }, (_, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a slide is its place in the version, which never changes
              <div key={i} className="ig-slide">
                <button
                  type="button"
                  className="vr-post__slide"
                  aria-label={`${d.open}: ${d.slide(i + 1, count)}`}
                  onClick={toReview}
                >
                  <img
                    src={slideUrl(i + 1)}
                    alt=""
                    loading={i === 0 ? "eager" : "lazy"}
                    decoding="async"
                    draggable={false}
                    onLoad={(e) => {
                      const img = e.currentTarget;
                      if (i === 0) setAspect(feedAspect(img.naturalWidth, img.naturalHeight));
                    }}
                  />
                </button>
              </div>
            ))}
          </div>
          {count > 1 && (
            <>
              <span className="ig-count">
                {page}/{count}
              </span>
              {page > 1 && (
                <button
                  type="button"
                  className="vr-post__nav vr-post__nav--prev"
                  aria-label={d.prev}
                  onClick={() => go(page - 1)}
                >
                  <Icon name="chevronLeft" size={16} />
                </button>
              )}
              {page < count && (
                <button
                  type="button"
                  className="vr-post__nav vr-post__nav--next"
                  aria-label={d.next}
                  onClick={() => go(page + 1)}
                >
                  <Icon name="chevronRight" size={16} />
                </button>
              )}
            </>
          )}
        </div>
        <IgActions count={count} page={page} />
        <IgCaption handle={handle} caption={caption} more={d.igMore} />
      </div>
      <div className="vr-post__acts">
        {can.approve && (
          <Button
            variant="primary"
            icon="check"
            loading={decide.isPending}
            onClick={() => decide.mutate({ decision: "approve" }, { onError: () => toast.show(w.failed, "error") })}
          >
            {w.approve}
          </Button>
        )}
        {can.adjust ? (
          <Button icon="edit" onClick={toReview}>
            {d.adjust}
          </Button>
        ) : (
          <Button icon="eye" onClick={toReview}>
            {d.open}
          </Button>
        )}
        {download.href && (
          <Button variant="ghost" icon="download" asChild>
            <a href={download.href} download={download.file}>
              {count > 1 ? d.downloadAll : w.download}
            </a>
          </Button>
        )}
      </div>
      <p className="vr-post__meta">
        <Chip tone={TONE[review.status]} icon={ICON[review.status]}>
          {w.status[review.status]}
        </Chip>
        <span>{facts}</span>
      </p>
    </section>
  );
}
