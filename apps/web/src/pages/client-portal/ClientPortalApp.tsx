import {
  Button,
  Card,
  Chip,
  cx,
  EmptyState,
  FilterToggle,
  GroupHeading,
  Icon,
  SearchField,
  Segmented,
  useVoiceRecorder,
  type VoiceTake,
} from "@talos/ui";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { IG, IgActions, IgAvatar, IgCaption, IgGlyph, IgHead } from "@/components/instagram/InstagramPost";
import { PortalRequestError } from "./api";
import type {
  ClientPortalData,
  ClientPost,
  PortalActions,
  PortalFiles,
  PostMark,
  PostMedia,
  PostStatus,
  PostType,
} from "./types";
import {
  ago,
  capitalize,
  clock,
  dayKey,
  hashtags,
  hourOf,
  type Locale,
  longDay,
  shortWhen,
  TYPE_ICON,
  type Words,
} from "./words";
import "./client-portal.css";

/**
 * The client's page of the approval portal in the team portal's structure (docs/adr/doug-0105-client-portal-loop.md
 * §4): Aprovar, a post's screen with its Instagram preview and the points the client marks on it, Calendário, Postados
 * and the notices. The link's page draws it from `/p/api/<token>`; the development gallery from a sample.
 */

export type ClientView =
  | { tab: "approve" | "calendar" | "posted" }
  | { post: string; version?: number; marking?: boolean; compose?: boolean; general?: boolean };

const WAITING: PostStatus[] = ["sent", "seen", "adjusted"];
const IN_ADJUST: PostStatus[] = ["adjust_requested", "adjusting"];
const TYPES: PostType[] = ["carousel", "reel", "story", "image"];
const DAY = 86_400_000;

interface Ctx {
  data: ClientPortalData;
  files: PortalFiles;
  actions: PortalActions;
  w: Words;
  locale: Locale;
  now: number;
  compact: boolean;
  say: (words: string) => void;
}

/** The server's source, one quiet link, where it offers it (docs/adr/doug-0125-source-offer.md). */
function SourceLink({ href, w }: { href: string | null | undefined; w: Words }) {
  if (!href) return null;
  return (
    <a className="cp-source" href={href} rel="noopener noreferrer">
      {w.sourceCode}
    </a>
  );
}

function useCompact() {
  const query = "(max-width: 767px)";
  const [compact, setCompact] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const on = () => setCompact(list.matches);
    list.addEventListener("change", on);
    return () => list.removeEventListener("change", on);
  }, []);
  return compact;
}

const versionOf = (post: ClientPost, version = post.version) =>
  post.versions.find((v) => v.version === version) ?? post.versions.at(-1);
const coverOf = (post: ClientPost, files: PortalFiles) => {
  const v = versionOf(post);
  const first = v?.media[0];
  if (v?.cover) return files.media(v.cover);
  return first && first.kind === "image" ? files.media(first.id) : null;
};
const tall = (type: PostType) => type === "reel" || type === "story";

export function ClientPortalApp({
  data,
  files,
  actions,
  w,
  locale,
  now,
  start = { tab: "approve" },
  bell: bellAtStart = false,
}: {
  data: ClientPortalData;
  files: PortalFiles;
  actions: PortalActions;
  w: Words;
  locale: Locale;
  now: number;
  start?: ClientView;
  bell?: boolean;
}) {
  const compact = useCompact();
  const [view, setView] = useState<ClientView>(start);
  const [bell, setBell] = useState(bellAtStart);
  const [lastTab, setLastTab] = useState<"approve" | "calendar" | "posted">("approve");
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(timer);
  }, [toast]);
  const ctx: Ctx = { data, files, actions, w, locale, now, compact, say: setToast };
  const waiting = data.posts.filter((p) => WAITING.includes(p.status));
  const unread = data.notices.filter((n) => !n.read).length;
  const open = (post: string) => {
    setView({ post });
    window.scrollTo(0, 0);
  };
  const go = (tab: "approve" | "calendar" | "posted") => {
    setLastTab(tab);
    setView({ tab });
    window.scrollTo(0, 0);
  };
  const post = "post" in view ? data.posts.find((p) => p.id === view.post) : undefined;
  const tab = "tab" in view ? view.tab : lastTab;
  const tabs = [
    {
      id: "approve" as const,
      label: w.tabs.approve,
      long: w.tabs.approveLong,
      icon: "approve" as const,
      badge: waiting.length,
    },
    { id: "calendar" as const, label: w.tabs.calendar, long: w.tabs.calendar, icon: "calendar" as const, badge: 0 },
    { id: "posted" as const, label: w.tabs.posted, long: w.tabs.posted, icon: "check" as const, badge: 0 },
  ];

  return (
    <div className="cp" data-compact={compact || undefined}>
      {!compact && (
        <aside className="cp-side">
          <Brand ctx={ctx} />
          <nav className="cp-nav" aria-label={w.approvals}>
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                className="cp-nav__item"
                aria-current={tab === t.id && !post ? "page" : undefined}
                onClick={() => go(t.id)}
              >
                <Icon name={t.icon} size={18} />
                <span>{t.long}</span>
                {t.badge > 0 && <span className="cp-count">{t.badge}</span>}
              </button>
            ))}
            <button type="button" className="cp-nav__item" onClick={() => setBell(true)}>
              <Icon name="bell" size={18} />
              <span>{w.tabs.notices}</span>
              {unread > 0 && <span className="cp-count">{unread}</span>}
            </button>
          </nav>
          <p className="cp-side__foot">
            {w.sentBy} <strong>{data.team.name}</strong>
            <SourceLink href={data.source} w={w} />
          </p>
        </aside>
      )}
      <main className="cp-main">
        {post ? (
          <PostScreen
            key={post.id}
            ctx={ctx}
            post={post}
            start={view as Extract<ClientView, { post: string }>}
            onBack={() => go(lastTab)}
          />
        ) : (
          <>
            {compact && (
              <header className="cp-top">
                <Brand ctx={ctx} />
                <button
                  type="button"
                  className="cp-iconbtn"
                  aria-label={w.noticesUnread(unread)}
                  onClick={() => setBell(true)}
                >
                  <Icon name="bell" size={20} />
                  {unread > 0 && <span className="cp-count cp-count--dot">{unread}</span>}
                </button>
              </header>
            )}
            {tab === "approve" && <ApproveScreen ctx={ctx} onOpen={open} />}
            {tab === "calendar" && <CalendarScreen ctx={ctx} onOpen={open} />}
            {tab === "posted" && <PostedScreen ctx={ctx} onOpen={open} />}
            {compact && <SourceLink href={data.source} w={w} />}
          </>
        )}
      </main>
      {compact && !post && (
        <nav className="cp-tabbar" aria-label={w.approvals}>
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className="cp-tabbar__item"
              aria-current={tab === t.id ? "page" : undefined}
              onClick={() => go(t.id)}
            >
              <span className="cp-tabbar__glyph">
                <Icon name={t.icon} size={20} />
                {t.badge > 0 && <span className="cp-count cp-count--dot">{t.badge}</span>}
              </span>
              {t.label}
            </button>
          ))}
        </nav>
      )}
      {bell && (
        <Notices
          ctx={ctx}
          onClose={() => setBell(false)}
          onOpen={(id, noticeId) => {
            setBell(false);
            void actions.readNotices([noticeId]).catch(() => undefined);
            open(id);
          }}
        />
      )}
      {toast && (
        <p className="cp-toast" role="status">
          {toast}
        </p>
      )}
    </div>
  );
}

function Mark({ ctx, size = 36 }: { ctx: Ctx; size?: number }) {
  return (
    <span className="cp-mark" style={{ width: size, height: size }} aria-hidden>
      {ctx.files.logo ? <img src={ctx.files.logo} alt="" /> : ctx.data.client.name.slice(0, 1)}
    </span>
  );
}

function TeamMark({ ctx }: { ctx: Ctx }) {
  return (
    <span className="cp-mark cp-mark--team" aria-hidden>
      {ctx.data.team.name.slice(0, 1)}
    </span>
  );
}

function Brand({ ctx }: { ctx: Ctx }) {
  return (
    <div className="cp-brand">
      <Mark ctx={ctx} />
      <div className="cp-brand__words">
        <strong>{ctx.data.client.name}</strong>
        <span>
          {ctx.w.approvals} · {ctx.data.team.name}
        </span>
      </div>
    </div>
  );
}

/* ── Aprovar ─────────────────────────────────────────────────────────────── */

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

function ApproveScreen({ ctx, onOpen }: { ctx: Ctx; onOpen: (id: string) => void }) {
  const { w, data } = ctx;
  const [query, setQuery] = useState("");
  const [only, setOnly] = useState<PostType | null>(null);
  const matches = (p: ClientPost) => !query || fold(`${p.title} ${p.caption}`).includes(fold(query));
  const waiting = data.posts
    .filter((p) => WAITING.includes(p.status) && matches(p))
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const types = TYPES.filter((t) => waiting.some((p) => p.type === t));
  const adjusting = data.posts.filter((p) => IN_ADJUST.includes(p.status) && matches(p));
  const approved = data.posts.filter((p) => p.status === "approved" && matches(p));
  const total = data.posts.filter((p) => WAITING.includes(p.status)).length;

  return (
    <div className="cp-page">
      <header className="cp-head">
        <div>
          <h1 className="cp-title">{w.tabs.approveLong}</h1>
          <p className="cp-sub">{total === 0 ? w.allDone : w.waitingCount(total)}</p>
        </div>
        <SearchField
          size="sm"
          className="cp-search"
          placeholder={w.search}
          aria-label={w.search}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onClear={() => setQuery("")}
          clearLabel={w.clearSearch}
        />
      </header>
      {types.length > 1 && (
        <fieldset className="cp-chips" aria-label={w.byType}>
          <FilterToggle pressed={only === null} onPressedChange={() => setOnly(null)}>
            {w.all} · {waiting.length}
          </FilterToggle>
          {types.map((t) => (
            <FilterToggle key={t} pressed={only === t} onPressedChange={(on) => setOnly(on ? t : null)}>
              {w.typeMany[t]} · {waiting.filter((p) => p.type === t).length}
            </FilterToggle>
          ))}
        </fieldset>
      )}
      {waiting.length === 0 ? (
        <EmptyState icon="approve" title={query ? w.noneFound : w.allApproved}>
          {query ? w.noneFoundText(query) : w.allApprovedText}
        </EmptyState>
      ) : (
        types
          .filter((t) => !only || only === t)
          .map((t) => {
            const list = waiting.filter((p) => p.type === t);
            return (
              <section key={t} className="cp-group">
                <GroupHeading title={w.typeMany[t]} count={list.length} />
                <ul className="cp-grid">
                  {list.map((p) => (
                    <li key={p.id}>
                      <PostCard ctx={ctx} post={p} onOpen={() => onOpen(p.id)} />
                    </li>
                  ))}
                </ul>
              </section>
            );
          })
      )}
      {!only && adjusting.length > 0 && (
        <section className="cp-group">
          <GroupHeading title={w.inAdjust} count={adjusting.length} />
          <Rows ctx={ctx} posts={adjusting} onOpen={onOpen} />
        </section>
      )}
      {!only && approved.length > 0 && (
        <section className="cp-group">
          <GroupHeading title={w.approvedWaiting} count={approved.length} />
          <Rows ctx={ctx} posts={approved} onOpen={onOpen} />
        </section>
      )}
    </div>
  );
}

function StatusChip({ w, status }: { w: Words; status: PostStatus }) {
  return (
    <Chip className="cp-status" data-status={status}>
      {w.status[status]}
    </Chip>
  );
}

function PostCard({ ctx, post, onOpen }: { ctx: Ctx; post: ClientPost; onOpen: () => void }) {
  const { w } = ctx;
  const media = versionOf(post)?.media ?? [];
  const cover = coverOf(post, ctx.files);
  return (
    <Card as="article" className="cp-card ac-card--interactive">
      <button type="button" className="cp-card__hit" onClick={onOpen} aria-label={w.reviewThis(post.title)} />
      <div className="cp-card__cover">
        {cover ? (
          <img src={cover} alt="" loading="lazy" />
        ) : (
          media[0]?.kind === "video" && (
            // A reel with no cover shows its own first second, as Instagram's grid would.
            <video src={`${ctx.files.media(media[0].id)}#t=1`} preload="metadata" muted playsInline aria-hidden />
          )
        )}
        <span className="cp-type">
          <Icon name={TYPE_ICON[post.type]} size={14} />
          {w.typeOne[post.type]}
        </span>
        {media.length > 1 && (
          <span className="cp-pages">
            <Icon name="layers" size={14} />
            {media.length}
          </span>
        )}
        {media[0]?.kind === "video" && (
          <span className="cp-play" aria-hidden>
            <Icon name="play" size={20} />
          </span>
        )}
      </div>
      <div className="cp-card__body">
        <h3 className="cp-card__title">{post.title}</h3>
        <p className="cp-card__meta">
          {post.version > 1 && <span>V{post.version}</span>}
          <span>{ago(w, post.updatedAt, ctx.now)}</span>
        </p>
        <StatusChip w={w} status={post.status} />
        <Button size="sm" block className="cp-card__go" tabIndex={-1} aria-hidden>
          {post.status === "adjusted" ? w.compareApprove : w.review}
        </Button>
      </div>
    </Card>
  );
}

function Rows({ ctx, posts, onOpen }: { ctx: Ctx; posts: ClientPost[]; onOpen: (id: string) => void }) {
  return (
    <ul className="cp-rows">
      {posts.map((p) => {
        const cover = coverOf(p, ctx.files);
        return (
          <li key={p.id}>
            <button type="button" className="cp-row" onClick={() => onOpen(p.id)}>
              <span className="cp-thumb">{cover && <img src={cover} alt="" />}</span>
              <span className="cp-row__words">
                <strong>{p.title}</strong>
                <span>
                  {ctx.w.typeOne[p.type]} · {ctx.w.hint[p.status]}
                </span>
              </span>
              <Icon name="chevronRight" size={16} />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/* ── A post's screen ─────────────────────────────────────────────────────── */

type Where = { page: number | null; x: number | null; y: number | null; atSeconds: number | null };

function PostScreen({
  ctx,
  post,
  start,
  onBack,
}: {
  ctx: Ctx;
  post: ClientPost;
  start: Extract<ClientView, { post: string }>;
  onBack: () => void;
}) {
  const { w, compact, actions } = ctx;
  const [version, setVersion] = useState(start.version ?? post.version);
  const [marking, setMarking] = useState(Boolean(start.marking));
  const [page, setPage] = useState(1);
  const [compose, setCompose] = useState<Where | null>(
    start.compose ? { page: 1, x: 0.58, y: 0.42, atSeconds: null } : null,
  );
  const [general, setGeneral] = useState(Boolean(start.general));
  const [busy, setBusy] = useState<"approve" | "send" | null>(null);
  const video = useRef<HTMLVideoElement | null>(null);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const current = version === post.version;
  const shown = versionOf(post, version);
  const media = shown?.media ?? [];
  const marks = post.marks.filter((m) => m.version === version);
  const drafts = marks.filter((m) => !m.sentAt);
  const canMark = post.can.mark && current;
  const compare = post.status === "adjusted" && post.versions.length > 1;
  const isVideo = media[0]?.kind === "video";

  // Opening a post is the client seeing it: once, as the page opens it.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void actions.open(post.id).catch(() => undefined);
  }, [actions, post.id]);
  useEffect(() => setVersion((v) => (v > post.version ? post.version : v)), [post.version]);

  const failed = (error: unknown) => {
    if (error instanceof PortalRequestError && error.code === "portal.version_changed") ctx.say(w.changed);
    else ctx.say((error instanceof PortalRequestError && w.refused[error.code]) || w.failed);
  };
  const approve = async () => {
    setBusy("approve");
    try {
      await actions.approve(post.id, post.version);
      ctx.say(w.approvedToast);
    } catch (error) {
      failed(error);
    } finally {
      setBusy(null);
    }
  };
  const send = async () => {
    setBusy("send");
    try {
      await actions.send(post.id);
      ctx.say(w.sentToast);
    } catch (error) {
      failed(error);
    } finally {
      setBusy(null);
    }
  };
  const markVideoHere = () => {
    const el = video.current;
    el?.pause();
    setCompose({ page: null, x: null, y: null, atSeconds: el ? Math.round(el.currentTime * 100) / 100 : 0 });
  };

  const actionsRow = (post.can.approve || post.can.mark) && current && (
    <div className="cp-actions">
      <div className="cp-actions__row">
        {canMark &&
          (isVideo ? (
            <Button icon="edit" onClick={markVideoHere}>
              {w.markVideo}
            </Button>
          ) : drafts.length > 0 && !marking ? (
            <Button icon="pin" onClick={() => setMarking(true)}>
              {w.markAnother}
            </Button>
          ) : (
            <Button icon={marking ? "close" : "pin"} aria-pressed={marking} onClick={() => setMarking((on) => !on)}>
              {marking ? w.cancel : w.markHere}
            </Button>
          ))}
        {drafts.length > 0 ? (
          <Button variant="primary" icon="send" loading={busy === "send"} onClick={() => void send()}>
            {w.sendMarks(drafts.length)}
          </Button>
        ) : (
          post.can.approve && (
            <Button variant="primary" icon="check" loading={busy === "approve"} onClick={() => void approve()}>
              {w.approve}
            </Button>
          )
        )}
      </div>
      {drafts.length > 0 && <p className="cp-quiet">{w.marksTogether}</p>}
      {!compact && canMark && (
        <Button variant="link" onClick={() => setGeneral(true)}>
          {w.general}
        </Button>
      )}
    </div>
  );

  const banner = compare && (
    <Card className="cp-compare">
      <div className="cp-compare__words">
        <strong>{w.adjustedTitle}</strong>
        <span>{w.adjustedText(post.version)}</span>
      </div>
      <Segmented
        block
        label={w.versionLabel}
        value={String(version)}
        onValueChange={(v) => setVersion(Number(v))}
        options={post.versions.map((v) => ({ value: String(v.version), label: `V${v.version}` }))}
      />
    </Card>
  );
  const when = post.publishedAt ?? post.scheduledFor;

  return (
    <div className="cp-post" data-marking={marking || undefined}>
      <header className="cp-post__bar">
        <Button variant="ghost" size="sm" icon="chevronLeft" onClick={onBack}>
          {w.back}
        </Button>
        {compact && <span className="cp-post__crumb">{post.title}</span>}
      </header>
      <div className="cp-post__cols">
        <div className="cp-stage">
          {compact && banner}
          <InstaFrame
            ctx={ctx}
            post={post}
            media={media}
            cover={shown?.cover ?? null}
            marks={marks}
            page={page}
            onPage={setPage}
            marking={marking && canMark}
            video={video}
            onTime={(t, d) => {
              setTime(t);
              if (d) setDuration(d);
            }}
            onPin={(x, y) => {
              setMarking(false);
              setCompose({ page, x, y, atSeconds: null });
            }}
          />
          {marking && <p className="cp-pinhint">{w.tapPoint}</p>}
          {isVideo && (
            <Timeline
              marks={marks}
              time={time}
              duration={duration}
              onSeek={(t) => {
                if (video.current) video.current.currentTime = t;
              }}
            />
          )}
        </div>
        <div className="cp-panel">
          <div className="cp-panel__head">
            <span className="cp-type cp-type--plain">
              <Icon name={TYPE_ICON[post.type]} size={14} />
              {w.typeOne[post.type]}
            </span>
            <h1 className="cp-post__title">{post.title}</h1>
            <p className="cp-statusline">
              <StatusChip w={w} status={post.status} />
              <span>{w.hint[post.status]}</span>
            </p>
            {when && (
              <p className="cp-fact">
                <Icon name="calendar" size={16} />
                {post.status === "published" ? w.wentOut : w.goesOut} {longDay(ctx.locale, when)} ·{" "}
                {hourOf(ctx.locale, when)}
              </p>
            )}
            {!current && (
              <p className="cp-fact">
                <Icon name="clock" size={16} />
                {w.olderVersion(version)}
                <Button variant="link" onClick={() => setVersion(post.version)}>
                  {w.seeVersion(post.version)}
                </Button>
              </p>
            )}
          </div>
          {!compact && banner}
          {!compact && actionsRow}
          {post.status === "approved" && <p className="cp-done">{w.approvedNote}</p>}
          {marks.length > 0 && (
            <Marks
              ctx={ctx}
              marks={marks}
              onSeek={(m) => {
                if (m.atSeconds !== null && video.current) video.current.currentTime = m.atSeconds;
                if (m.page) setPage(m.page);
              }}
            />
          )}
          {compact && canMark && (
            <Button variant="link" className="cp-general" onClick={() => setGeneral(true)}>
              {w.general}
            </Button>
          )}
          <Caption w={w} caption={post.caption} />
          {post.versions.length > 1 && (
            <Card className="cp-box">
              <GroupHeading title={w.versions} count={post.versions.length} level={3} />
              <ul className="cp-list">
                {[...post.versions].reverse().map((v) => (
                  <li key={v.version}>
                    <button
                      type="button"
                      className="cp-line"
                      aria-current={v.version === version ? "true" : undefined}
                      onClick={() => setVersion(v.version)}
                    >
                      <span className="cp-vtag">V{v.version}</span>
                      <span className="cp-line__words">
                        <strong>{v.version === post.version ? w.current : w.previous}</strong>
                        {v.note && <span>{v.note}</span>}
                        <small>
                          {shortWhen(ctx.locale, v.at)} · {ctx.data.team.name}
                        </small>
                      </span>
                      {v.version === version && <Icon name="eye" size={16} />}
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card className="cp-box">
            <GroupHeading title={w.historyTitle} count={post.history.length} level={3} />
            <ul className="cp-list">
              {post.history.map((h) => (
                <li key={h.id} className="cp-hist" data-kind={h.kind}>
                  <span className="cp-hist__dot" aria-hidden />
                  <span className="cp-line__words">
                    <strong>{w.history[h.kind](h.version)}</strong>
                    {h.kind === "new_version" && h.text && <span className="cp-hist__note">“{h.text}”</span>}
                    <small>
                      {shortWhen(ctx.locale, h.at)} · {h.by ?? ctx.data.team.name} · V{h.version}
                    </small>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>
      {compact && actionsRow && <div className="cp-dock">{actionsRow}</div>}
      {compose && (
        <MarkSheet
          ctx={ctx}
          post={post}
          media={media}
          where={compose}
          onClose={() => setCompose(null)}
          onFailed={failed}
        />
      )}
      {general && <GeneralSheet ctx={ctx} post={post} onClose={() => setGeneral(false)} onFailed={failed} />}
    </div>
  );
}

function InstaFrame({
  ctx,
  post,
  media,
  cover,
  marks,
  page,
  onPage,
  marking,
  video,
  onTime,
  onPin,
}: {
  ctx: Ctx;
  post: ClientPost;
  media: PostMedia[];
  cover: string | null;
  marks: PostMark[];
  page: number;
  onPage: (page: number) => void;
  marking: boolean;
  video: RefObject<HTMLVideoElement | null>;
  onTime: (time: number, duration: number) => void;
  onPin: (x: number, y: number) => void;
}) {
  const { w, files } = ctx;
  const strip = useRef<HTMLDivElement>(null);
  const [aspect, setAspect] = useState(tall(post.type) ? 9 / 16 : 0.8);
  const [playing, setPlaying] = useState(false);
  const handle = ctx.data.client.handle;
  useEffect(() => {
    const el = strip.current;
    if (el?.clientWidth) el.scrollTo({ left: (page - 1) * el.clientWidth, behavior: "smooth" });
  }, [page]);
  const avatar = <IgAvatar name={ctx.data.client.name} logo={files.logo} />;
  const pins = (index: number) =>
    marks
      .map((m, i) => ({ m, n: i + 1 }))
      .filter(({ m }) => m.page === index + 1 && m.x !== null && m.y !== null)
      .map(({ m, n }) => (
        <span
          key={m.id}
          className="cp-pin"
          data-draft={!m.sentAt || undefined}
          style={{ left: `${(m.x ?? 0) * 100}%`, top: `${(m.y ?? 0) * 100}%` }}
        >
          {n}
        </span>
      ));
  const frame = (
    <div className="ig-media" style={{ aspectRatio: String(aspect) }} data-marking={marking || undefined}>
      <div
        ref={strip}
        className="ig-strip"
        onScroll={(e) => {
          const el = e.currentTarget;
          const next = Math.round(el.scrollLeft / Math.max(1, el.clientWidth)) + 1;
          if (next !== page) onPage(next);
        }}
      >
        {media.map((m, i) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: the pin mode's tap is the point itself; the general request is the keyboard's way
          // biome-ignore lint/a11y/useKeyWithClickEvents: a point on a picture is chosen by pointer
          <div
            key={m.id}
            className="ig-slide"
            onClick={(e) => {
              if (!marking) return;
              const box = e.currentTarget.getBoundingClientRect();
              onPin((e.clientX - box.left) / box.width, (e.clientY - box.top) / box.height);
            }}
          >
            {m.kind === "video" ? (
              // biome-ignore lint/a11y/useMediaCaption: the client's own post, as it goes out
              <video
                ref={i === 0 ? video : undefined}
                src={files.media(m.id)}
                poster={cover ? files.media(cover) : undefined}
                playsInline
                preload="metadata"
                loop
                onClick={(e) => {
                  const el = e.currentTarget;
                  if (el.paused) void el.play();
                  else el.pause();
                }}
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onLoadedMetadata={(e) => onTime(0, e.currentTarget.duration)}
                onTimeUpdate={(e) => onTime(e.currentTarget.currentTime, e.currentTarget.duration)}
              />
            ) : (
              <img
                src={files.media(m.id)}
                alt=""
                onLoad={(e) => {
                  if (i !== 0 || tall(post.type)) return;
                  const img = e.currentTarget;
                  if (img.naturalWidth && img.naturalHeight) {
                    // Instagram's feed shows a picture between 4:5 and 1.91:1.
                    setAspect(Math.min(1.91, Math.max(0.8, img.naturalWidth / img.naturalHeight)));
                  }
                }}
              />
            )}
            {pins(i)}
          </div>
        ))}
      </div>
      {media.length > 1 && (
        <span className="ig-count">
          {page}/{media.length}
        </span>
      )}
      {post.type === "story" && (
        <div className="ig-storybars">
          {media.map((m) => (
            <span key={m.id} />
          ))}
        </div>
      )}
      {media[0]?.kind === "video" && !playing && (
        <span className="ig-bigplay" aria-hidden>
          <Icon name="play" size={20} />
        </span>
      )}
      {post.type === "reel" && (
        <>
          <div className="ig-rail" aria-hidden>
            <IgGlyph d={IG.heart} />
            <IgGlyph d={IG.comment} />
            <IgGlyph d={IG.repost} />
            <IgGlyph d={IG.send} />
          </div>
          <div className="ig-reelfoot">
            <p className="ig-who">
              {avatar}
              <strong>{handle}</strong>
              <span className="ig-follow">{ctx.locale === "pt-BR" ? "Seguir" : "Follow"}</span>
            </p>
            <p className="ig-reelcap">{post.caption.split("\n")[0] || post.title}</p>
          </div>
        </>
      )}
    </div>
  );
  if (tall(post.type)) return <div className="ig ig--tall">{frame}</div>;
  return (
    <div className="ig">
      <IgHead avatar={avatar} handle={handle} />
      {frame}
      <IgActions count={media.length} page={page} />
      <IgCaption
        handle={handle}
        caption={post.caption}
        empty={w.noCaption}
        more={ctx.locale === "pt-BR" ? "mais" : "more"}
      />
    </div>
  );
}

function Timeline({
  marks,
  time,
  duration,
  onSeek,
}: {
  marks: PostMark[];
  time: number;
  duration: number;
  onSeek: (t: number) => void;
}) {
  const total = duration > 0 && Number.isFinite(duration) ? duration : 0;
  return (
    <div className="cp-timeline">
      <div className="cp-timeline__track">
        <span className="cp-timeline__done" style={{ width: total ? `${(time / total) * 100}%` : "0%" }} />
        {total > 0 &&
          marks
            .filter((m) => m.atSeconds !== null)
            .map((m) => (
              <button
                key={m.id}
                type="button"
                className="cp-timeline__tick"
                data-draft={!m.sentAt || undefined}
                style={{ left: `${((m.atSeconds ?? 0) / total) * 100}%` }}
                aria-label={clock(m.atSeconds ?? 0)}
                onClick={() => onSeek(m.atSeconds ?? 0)}
              />
            ))}
      </div>
      <span className="cp-timeline__clock">
        {clock(time)} / {clock(total)}
      </span>
    </div>
  );
}

function Voice({ src, seconds, wave, w }: { src: string; seconds: number; wave: number[]; w: Words }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const bars = wave.length ? wave : Array.from({ length: 24 }, () => 0.3);
  return (
    <span className="cp-voice">
      <button
        type="button"
        className="cp-voice__play"
        aria-label={w.listen}
        onClick={() => {
          const el = audio.current;
          if (!el) return;
          if (el.paused) void el.play();
          else el.pause();
        }}
      >
        <Icon name={playing ? "pause" : "play"} size={14} />
      </button>
      <span className="cp-voice__wave" aria-hidden>
        {bars.map((h, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a wave's bars are its positions
          <i key={i} style={{ height: `${4 + Math.min(1, Math.max(0, h)) * 20}px` }} />
        ))}
      </span>
      <span className="cp-voice__time">{clock(seconds)}</span>
      {/* biome-ignore lint/a11y/useMediaCaption: the client's own voice note, its words written beside it */}
      <audio
        ref={audio}
        src={src}
        preload="none"
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
      />
    </span>
  );
}

function Marks({ ctx, marks, onSeek }: { ctx: Ctx; marks: PostMark[]; onSeek: (mark: PostMark) => void }) {
  const { w } = ctx;
  const drafts = marks.filter((m) => !m.sentAt).length;
  const [removing, setRemoving] = useState<string | null>(null);
  return (
    <Card className="cp-box">
      <GroupHeading title={w.marks} count={marks.length} note={drafts > 0 ? w.toSend(drafts) : undefined} level={3} />
      <ul className="cp-list">
        {marks.map((m, i) => (
          <li key={m.id} className="cp-markrow" data-draft={!m.sentAt || undefined}>
            <button type="button" className="cp-markrow__n" onClick={() => onSeek(m)} aria-label={String(i + 1)}>
              {i + 1}
            </button>
            <span className="cp-line__words">
              <span className="cp-where">
                {m.atSeconds !== null ? (
                  <>
                    <Icon name="clock" size={14} />
                    {clock(m.atSeconds)}
                  </>
                ) : m.page !== null ? (
                  <>
                    <Icon name="pin" size={14} />
                    {w.slide(m.page)}
                  </>
                ) : (
                  w.wholePost
                )}
              </span>
              {m.voice && (
                <Voice w={w} src={ctx.files.mark(m.id, "voice")} seconds={m.voice.seconds} wave={m.voice.wave} />
              )}
              {m.text ? (
                <span className="cp-markrow__text">
                  {m.voice && <small className="cp-tag">{w.transcription}</small>}
                  {m.text}
                </span>
              ) : (
                m.voice && (
                  <small className="cp-quiet">
                    {m.voice.transcription === "pending" ? w.transcribing : w.notTranscribed}
                  </small>
                )
              )}
              {m.attachments.length > 0 && (
                <span className="cp-files">
                  {m.attachments.map((a) => (
                    <a
                      key={a.id}
                      href={ctx.files.mark(m.id, a.id)}
                      target="_blank"
                      rel="noreferrer"
                      className="cp-file"
                    >
                      {a.contentType.startsWith("image/") ? (
                        <img src={ctx.files.mark(m.id, a.id)} alt={a.name} />
                      ) : (
                        <Icon name="file" size={16} />
                      )}
                    </a>
                  ))}
                </span>
              )}
              {m.links.map((l) => (
                <a key={l} href={l} target="_blank" rel="noreferrer" className="cp-link">
                  {l.replace(/^https?:\/\//, "")}
                </a>
              ))}
              <small>{m.sentAt ? `${w.youSent} ${ago(w, m.sentAt, ctx.now)}` : w.youDraft}</small>
            </span>
            {!m.sentAt && (
              <Button
                variant="ghost"
                size="sm"
                icon="trash"
                iconOnly
                aria-label={w.removeMark}
                loading={removing === m.id}
                onClick={() => {
                  setRemoving(m.id);
                  void ctx.actions
                    .unmark(m.id)
                    .catch(() => ctx.say(w.failed))
                    .finally(() => setRemoving(null));
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Caption({ w, caption }: { w: Words; caption: string }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = caption.trim();
  return (
    <Card className="cp-box">
      <GroupHeading
        title={w.caption}
        note={text ? w.captionCount(text.length, hashtags(text)) : undefined}
        aside={
          text ? (
            <Button
              size="sm"
              icon={copied ? "check" : "copy"}
              onClick={() => {
                void navigator.clipboard?.writeText(text).then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                });
              }}
            >
              {copied ? w.copied : w.copy}
            </Button>
          ) : undefined
        }
        level={3}
      />
      {text ? (
        <>
          <p className="cp-caption" data-open={open || undefined}>
            {text.split(/(#[\p{L}\d_]+|@[\w.]+)/u).map((part, i) =>
              /^[#@]/.test(part) ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: the caption's pieces in their order
                <span key={i} className="cp-tagword">
                  {part}
                </span>
              ) : (
                part
              ),
            )}
          </p>
          {text.length > 220 && (
            <Button variant="link" onClick={() => setOpen((o) => !o)}>
              {open ? w.seeLess : w.seeMore}
            </Button>
          )}
        </>
      ) : (
        <p className="cp-quiet">{w.noCaption}</p>
      )}
    </Card>
  );
}

function Sheet({
  title,
  close,
  onClose,
  children,
  foot,
  side,
}: {
  title: string;
  close: string;
  onClose: () => void;
  children: ReactNode;
  foot?: ReactNode;
  side?: boolean;
}) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the backdrop closes the sheet; Esc and its close button are the keyboard's
    <div className={cx("cp-sheetwrap", side && "cp-sheetwrap--side")} role="presentation" onClick={onClose}>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Esc closes it (above); the click only keeps it from the backdrop */}
      <section
        className={cx("cp-sheet", side && "cp-sheet--side")}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="cp-sheet__head">
          <h2>{title}</h2>
          <Button variant="ghost" size="sm" icon="close" iconOnly aria-label={close} onClick={onClose} />
        </header>
        {children}
        {foot && <footer className="cp-sheet__foot">{foot}</footer>}
      </section>
    </div>
  );
}

const ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,image/heic,application/pdf,video/mp4,video/quicktime,video/webm";

function Chosen({ files, onRemove, w }: { files: File[]; onRemove: (i: number) => void; w: Words }) {
  if (files.length === 0) return null;
  return (
    <ul className="cp-chosen">
      {files.map((f, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: files chosen in order; two may share a name
        <li key={`${f.name}-${i}`}>
          <Icon name={f.type.startsWith("image/") ? "image" : "file"} size={16} />
          <span>{f.name}</span>
          <Button
            variant="ghost"
            size="sm"
            icon="close"
            iconOnly
            aria-label={w.removeFile(f.name)}
            onClick={() => onRemove(i)}
          />
        </li>
      ))}
    </ul>
  );
}

const downsample = (peaks: number[], n: number) => {
  if (peaks.length <= n) return peaks;
  const step = peaks.length / n;
  return Array.from({ length: n }, (_, i) =>
    Math.max(0, ...peaks.slice(Math.floor(i * step), Math.floor((i + 1) * step))),
  );
};

function MarkSheet({
  ctx,
  post,
  media,
  where,
  onClose,
  onFailed,
}: {
  ctx: Ctx;
  post: ClientPost;
  media: PostMedia[];
  where: Where;
  onClose: () => void;
  onFailed: (error: unknown) => void;
}) {
  const { w } = ctx;
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [voice, setVoice] = useState<VoiceTake | null>(null);
  const [saving, setSaving] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const wave = useRef<HTMLCanvasElement | null>(null);
  const rec = useVoiceRecorder(
    {
      onTake: (take) => setVoice(take),
      onNotice: (notice) => {
        if (notice === "blocked" || notice === "noMic" || notice === "failed") ctx.say(w.micBlocked);
      },
    },
    wave,
  );
  const recording = rec.phase !== "idle";
  const slide = where.page ? media[where.page - 1] : media[0];
  const video = where.atSeconds !== null;
  const save = async () => {
    setSaving(true);
    try {
      await ctx.actions.mark(post.id, {
        version: post.version,
        page: where.page,
        x: where.x,
        y: where.y,
        atSeconds: where.atSeconds,
        text,
        voice: voice
          ? {
              blob: voice.blob,
              fileName: voice.contentType.includes("mp4") ? "nota.m4a" : "nota.webm",
              seconds: voice.durationMs / 1000,
              wave: downsample(voice.peaks, 48),
            }
          : null,
        files,
        links: [],
      });
      onClose();
    } catch (error) {
      onFailed(error);
    } finally {
      setSaving(false);
    }
  };
  const ready = Boolean(text.trim() || voice || files.length);
  return (
    <Sheet
      title={w.markSheet}
      close={w.close}
      onClose={onClose}
      foot={
        <div className="cp-composer">
          <Button icon="plus" iconOnly aria-label={w.attach} onClick={() => picker.current?.click()} />
          <input
            ref={picker}
            type="file"
            multiple
            accept={ACCEPT}
            hidden
            onChange={(e) => {
              const chosen = [...(e.currentTarget.files ?? [])];
              setFiles((was) => [...was, ...chosen].slice(0, 6));
              e.currentTarget.value = "";
            }}
          />
          {recording ? (
            <span className="cp-recording" role="status">
              <span className="cp-recording__dot" aria-hidden />
              <canvas ref={wave} className="cp-recording__wave" aria-hidden />
              <span>{clock(rec.seconds)}</span>
            </span>
          ) : (
            <textarea
              rows={1}
              placeholder={video ? w.markPlaceholderVideo : w.markPlaceholder}
              aria-label={video ? w.markPlaceholderVideo : w.markPlaceholder}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
          )}
          {recording ? (
            <Button
              variant="primary"
              icon="stop"
              iconOnly
              aria-label={w.stopRecording}
              onClick={() => void rec.send()}
            />
          ) : ready ? (
            <Button
              variant="primary"
              icon="send"
              iconOnly
              aria-label={w.save}
              loading={saving}
              onClick={() => void save()}
            />
          ) : (
            <Button variant="primary" icon="mic" iconOnly aria-label={w.record} onClick={() => rec.begin()} />
          )}
        </div>
      }
    >
      <div className="cp-sheet__body">
        <div className="cp-wherecard">
          <span className="cp-wherecard__thumb">
            {slide && slide.kind === "image" ? (
              <img src={ctx.files.media(slide.id)} alt="" />
            ) : (
              <Icon name="video" size={20} />
            )}
            {where.x !== null && where.y !== null && (
              <span className="cp-pin cp-pin--mini" style={{ left: `${where.x * 100}%`, top: `${where.y * 100}%` }} />
            )}
          </span>
          <span className="cp-line__words">
            <strong>
              {video ? w.ofVideo(clock(where.atSeconds ?? 0)) : where.page ? w.slide(where.page) : w.wholePost}
            </strong>
            <small>{video ? w.momentOfVideo : w.pointOnImage}</small>
          </span>
        </div>
        {voice && (
          <div className="cp-voicekept">
            <Icon name="mic" size={16} />
            <span>
              {w.voiceKept} · {clock(voice.durationMs / 1000)}
            </span>
            <Button
              variant="ghost"
              size="sm"
              icon="trash"
              iconOnly
              aria-label={w.removeVoice}
              onClick={() => setVoice(null)}
            />
          </div>
        )}
        <Chosen files={files} w={w} onRemove={(i) => setFiles((was) => was.filter((_, j) => j !== i))} />
        <p className="cp-quiet">{w.markHint}</p>
      </div>
    </Sheet>
  );
}

function GeneralSheet({
  ctx,
  post,
  onClose,
  onFailed,
}: {
  ctx: Ctx;
  post: ClientPost;
  onClose: () => void;
  onFailed: (error: unknown) => void;
}) {
  const { w } = ctx;
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [links, setLinks] = useState<string[]>([]);
  const [link, setLink] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const addLink = () => {
    const raw = link.trim();
    if (!raw) return;
    try {
      const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      if (!url.hostname.includes(".")) throw new Error("no host");
      setLinks((was) => [...new Set([...was, url.toString()])].slice(0, 20));
      setLink("");
      setProblem(null);
    } catch {
      setProblem(w.badLink);
    }
  };
  const send = async () => {
    if (!text.trim() && files.length === 0 && links.length === 0) {
      setProblem(w.emptyRequest);
      return;
    }
    setSaving(true);
    try {
      await ctx.actions.request(post.id, { version: post.version, text, files, links });
      ctx.say(w.sentToast);
      onClose();
    } catch (error) {
      onFailed(error);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Sheet
      title={w.askChange}
      close={w.close}
      onClose={onClose}
      foot={
        <div className="cp-sheet__buttons">
          <Button onClick={onClose}>{w.cancel}</Button>
          <Button variant="primary" icon="send" loading={saving} onClick={() => void send()}>
            {w.sendRequest}
          </Button>
        </div>
      }
    >
      <div className="cp-sheet__body">
        <p className="cp-quiet">{w.askChangeText(w.typeOne[post.type].toLowerCase())}</p>
        <label className="cp-field">
          <span>{w.whatToChange}</span>
          <textarea
            rows={5}
            placeholder={w.whatToChangeExample}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        <button type="button" className="cp-drop" onClick={() => picker.current?.click()}>
          <Icon name="upload" size={20} />
          <strong>{w.addFiles}</strong>
          <small>{w.filesLimit}</small>
        </button>
        <input
          ref={picker}
          type="file"
          multiple
          accept={ACCEPT}
          hidden
          onChange={(e) => {
            const chosen = [...(e.currentTarget.files ?? [])];
            setFiles((was) => [...was, ...chosen].slice(0, 10));
            e.currentTarget.value = "";
          }}
        />
        <Chosen files={files} w={w} onRemove={(i) => setFiles((was) => was.filter((_, j) => j !== i))} />
        <div className="cp-field">
          <span>{w.links}</span>
          <span className="cp-linkrow">
            <input
              placeholder={w.pasteLink}
              aria-label={w.pasteLink}
              value={link}
              onChange={(e) => setLink(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addLink();
                }
              }}
            />
            <Button size="sm" onClick={addLink}>
              {w.add}
            </Button>
          </span>
          {links.map((l) => (
            <span key={l} className="cp-linkchip">
              {l.replace(/^https?:\/\//, "")}
              <Button
                variant="ghost"
                size="sm"
                icon="close"
                iconOnly
                aria-label={w.removeFile(l)}
                onClick={() => setLinks((was) => was.filter((x) => x !== l))}
              />
            </span>
          ))}
        </div>
        {problem && (
          <p className="cp-problem" role="alert">
            {problem}
          </p>
        )}
      </div>
    </Sheet>
  );
}

/* ── Calendário ──────────────────────────────────────────────────────────── */

function CalendarScreen({ ctx, onOpen }: { ctx: Ctx; onOpen: (id: string) => void }) {
  const { w, data, locale, compact, files } = ctx;
  const [offset, setOffset] = useState(0);
  const when = (p: ClientPost) => p.publishedAt ?? p.scheduledFor;
  const dated = data.posts
    .filter((p) => when(p) && ["approved", "scheduled", "published"].includes(p.status))
    .sort((a, b) => Date.parse(when(a) ?? "") - Date.parse(when(b) ?? ""));
  const today = dayKey(ctx.now);
  const monday = useMemo(() => {
    const d = new Date(`${today}T12:00:00`);
    const dow = (d.getDay() + 6) % 7;
    return d.getTime() - (dow + 7) * DAY + offset * 28 * DAY;
  }, [today, offset]);
  const days = Array.from({ length: 35 }, (_, i) => dayKey(monday + i * DAY));
  const byDay = (key: string) => dated.filter((p) => dayKey(when(p) ?? "") === key);
  const fmt = (key: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, options).format(new Date(`${key}T12:00:00`)).replace(".", "");
  const first = days[0] ?? today;
  const last = days[34] ?? today;
  const range = `${fmt(first, { day: "numeric", month: "short" })} – ${fmt(last, { day: "numeric", month: "short", year: "numeric" })}`;
  const agendaDays = days.filter((d) => d === today || byDay(d).length > 0);
  return (
    <div className="cp-page">
      <header className="cp-head">
        <div>
          <h1 className="cp-title">{w.calendarTitle}</h1>
          <p className="cp-sub">{w.calendarText}</p>
        </div>
      </header>
      <div className="cp-calbar">
        <span className="cp-calbar__nav">
          <Button
            size="sm"
            icon="chevronLeft"
            iconOnly
            aria-label={w.earlier}
            onClick={() => setOffset((o) => o - 1)}
          />
          <Button size="sm" disabled={offset === 0} onClick={() => setOffset(0)}>
            {w.today}
          </Button>
          <Button size="sm" icon="chevronRight" iconOnly aria-label={w.later} onClick={() => setOffset((o) => o + 1)} />
        </span>
        <span className="cp-calbar__range">{range}</span>
      </div>
      {compact ? (
        <div className="cp-agenda">
          {agendaDays.map((d) => (
            <section key={d} className="cp-agenda__day">
              <h2 data-today={d === today || undefined}>
                {d === today ? w.todayDot : ""}
                {capitalize(fmt(d, { weekday: "long", day: "numeric", month: "short" }))}
              </h2>
              {byDay(d).length === 0 ? (
                <p className="cp-quiet">{w.nothingScheduled}</p>
              ) : (
                <ul className="cp-rows">
                  {byDay(d).map((p) => {
                    const cover = coverOf(p, files);
                    return (
                      <li key={p.id}>
                        <button type="button" className="cp-row" onClick={() => onOpen(p.id)}>
                          <span className="cp-row__time">{hourOf(locale, when(p) ?? "")}</span>
                          <span className="cp-thumb">{cover && <img src={cover} alt="" />}</span>
                          <span className="cp-row__words">
                            <strong>{p.title}</strong>
                            <span>{w.typeOne[p.type]}</span>
                          </span>
                          <StatusChip w={w} status={p.status} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          ))}
        </div>
      ) : (
        <section className="cp-month" aria-label={w.calendarTitle}>
          {w.weekdays.map((d) => (
            <span key={d} className="cp-month__dow" aria-hidden>
              {d}
            </span>
          ))}
          {days.map((d) => (
            <div
              key={d}
              className="cp-month__cell"
              data-today={d === today || undefined}
              data-past={d < today || undefined}
            >
              <span className="cp-month__num">{Number(d.slice(8))}</span>
              {byDay(d).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="cp-event"
                  data-status={p.status}
                  onClick={() => onOpen(p.id)}
                >
                  <span className="cp-event__time">{hourOf(locale, when(p) ?? "")}</span>
                  <span className="cp-event__title">{p.title}</span>
                </button>
              ))}
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

/* ── Postados ────────────────────────────────────────────────────────────── */

function PostedScreen({ ctx, onOpen }: { ctx: Ctx; onOpen: (id: string) => void }) {
  const { w, data, locale, compact, files } = ctx;
  const [offset, setOffset] = useState(0);
  const month = useMemo(() => {
    const d = new Date(ctx.now);
    return new Date(d.getFullYear(), d.getMonth() + offset, 1);
  }, [ctx.now, offset]);
  const key = `${month.getFullYear()}-${String(month.getMonth() + 1).padStart(2, "0")}`;
  const posted = data.posts
    .filter((p) => p.status === "published" && p.publishedAt && dayKey(p.publishedAt).startsWith(key))
    .sort((a, b) => Date.parse(b.publishedAt ?? "") - Date.parse(a.publishedAt ?? ""));
  const label = capitalize(new Intl.DateTimeFormat(locale, { month: "long", year: "numeric" }).format(month));
  return (
    <div className="cp-page">
      <header className="cp-head">
        <div>
          <h1 className="cp-title">{w.postedTitle}</h1>
          <p className="cp-sub">{w.postedText}</p>
        </div>
      </header>
      <div className="cp-calbar">
        <span className="cp-calbar__nav">
          <Button
            size="sm"
            icon="chevronLeft"
            iconOnly
            aria-label={w.prevMonth}
            onClick={() => setOffset((o) => o - 1)}
          />
          <span className="cp-calbar__month">{label}</span>
          <Button
            size="sm"
            icon="chevronRight"
            iconOnly
            aria-label={w.nextMonth}
            disabled={offset >= 0}
            onClick={() => setOffset((o) => o + 1)}
          />
        </span>
      </div>
      {posted.length === 0 ? (
        <EmptyState icon="check" title={w.nothingPosted}>
          {w.nothingPostedText}
        </EmptyState>
      ) : (
        <ul className={cx("cp-posted", !compact && "cp-posted--wide")}>
          {posted.map((p) => {
            const cover = coverOf(p, files);
            const media = versionOf(p)?.media ?? [];
            return (
              <li key={p.id}>
                <Card className="cp-postedcard">
                  <button
                    type="button"
                    className="cp-postedcard__cover"
                    onClick={() => onOpen(p.id)}
                    aria-label={p.title}
                  >
                    {cover && <img src={cover} alt="" />}
                    {media[0]?.kind === "video" && (
                      <span className="cp-play" aria-hidden>
                        <Icon name="play" size={18} />
                      </span>
                    )}
                  </button>
                  <div className="cp-postedcard__body">
                    <p className="cp-postedcard__meta">
                      <Icon name={TYPE_ICON[p.type]} size={14} />
                      {w.typeOne[p.type]} · {shortWhen(locale, p.publishedAt ?? "")}
                    </p>
                    <h3 className="cp-card__title">{p.title}</h3>
                    <div className="cp-postedcard__acts">
                      <Button size="sm" icon="download" asChild>
                        <a href={files.download(p.id)} download>
                          {media[0]?.kind === "video"
                            ? w.downloadVideo
                            : media.length > 1
                              ? w.downloadImages
                              : w.downloadImage}
                        </a>
                      </Button>
                      {p.postUrl && (
                        <Button size="sm" variant="ghost" icon="external" asChild>
                          <a href={p.postUrl} target="_blank" rel="noreferrer">
                            {w.seePost}
                          </a>
                        </Button>
                      )}
                    </div>
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* ── Avisos ──────────────────────────────────────────────────────────────── */

function Notices({
  ctx,
  onClose,
  onOpen,
}: {
  ctx: Ctx;
  onClose: () => void;
  onOpen: (postId: string, noticeId: string) => void;
}) {
  const { w, data, now, locale } = ctx;
  const [only, setOnly] = useState<"all" | "unread">("all");
  const unread = data.notices.filter((n) => !n.read).length;
  const groups = useMemo(() => {
    const out = new Map<string, ClientPortalData["notices"]>();
    for (const n of data.notices.filter((one) => only === "all" || !one.read)) {
      const key = dayKey(n.at);
      const label =
        key === dayKey(now) ? w.today : key === dayKey(now - DAY) ? w.yesterday : capitalize(longDay(locale, n.at));
      out.set(label, [...(out.get(label) ?? []), n]);
    }
    return [...out.entries()];
  }, [data.notices, only, now, locale, w]);
  return (
    <Sheet title={w.notices} close={w.close} onClose={onClose} side>
      <div className="cp-notice__bar">
        <Segmented
          size="sm"
          label={w.show}
          value={only}
          onValueChange={setOnly}
          options={[
            { value: "all", label: w.allNotices },
            { value: "unread", label: w.unread(unread) },
          ]}
        />
        {unread > 0 && (
          <Button variant="link" onClick={() => void ctx.actions.readNotices("all").catch(() => ctx.say(w.failed))}>
            {w.readAll}
          </Button>
        )}
      </div>
      <div className="cp-sheet__body">
        {groups.length === 0 && <p className="cp-quiet">{w.noNotices}</p>}
        {groups.map(([label, list]) => (
          <section key={label} className="cp-notice__group">
            <h3>{label}</h3>
            <ul className="cp-list">
              {list.map((n) => {
                const post = data.posts.find((p) => p.id === n.postId);
                const cover = post ? coverOf(post, ctx.files) : null;
                return (
                  <li key={n.id}>
                    <button
                      type="button"
                      className="cp-notice"
                      data-unread={!n.read || undefined}
                      onClick={() => onOpen(n.postId, n.id)}
                    >
                      <TeamMark ctx={ctx} />
                      <span className="cp-line__words">
                        <span>{w.notice[n.kind](post?.title ?? "", data.team.name)}</span>
                        <small>
                          {data.team.name} · {ago(w, n.at, now)}
                        </small>
                      </span>
                      {cover && (
                        <span className="cp-thumb">
                          <img src={cover} alt="" />
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </Sheet>
  );
}
