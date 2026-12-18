import {
  MISSIONS_WAITING_COUNT,
  useApprovals,
  useArtifactsWeek,
  useCalendar,
  useMissionList,
  usePortalOverview,
  usePortalPipeline,
  useRoutines,
  useSetChatPrefs,
  useVideoReviews,
  useWaitingOnMe,
  useWhatsApp,
  useWorkingRuns,
} from "@talos/client";
import { clientChangeRequests } from "@talos/client/lib/decisions";
import { relativeTime } from "@talos/client/lib/format";
import {
  type HomeWidget,
  homeWidgetsOf,
  moveWidget,
  toggleWidget,
  WIDGET_ICONS,
  widgetChoices,
  widgetPages,
} from "@talos/client/lib/home-widgets";
import { portalClientName, portalTotals } from "@talos/client/lib/portal";
import { shownName } from "@talos/client/lib/shown-name";
import { whatsappQueue } from "@talos/client/lib/whatsapp-shown";
import { Button, Dialog, DialogBody, Icon, type IconName, useMotionCue } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useDecisionsCount } from "@/hooks/useDecisionsCount";
import { useDirectory } from "@/hooks/useDirectory";
import { STORAGE_KEYS, sessionStore } from "@/lib/storage";
import { approvalPictureId, usePictureUrl } from "@/pages/Decisions";
import { useOrg } from "../org-context";
import { usePortalOn } from "../SidebarSetup";
import { useWords } from "../whatsapp/words";

/*
 * The home's widgets (docs/adr/doug-0055-redesign-vidro.md): a row that swipes sideways, two to a page, dots under it.
 * The swipe is the browser's own scroll with snap points (the compositor moves it, no JavaScript per frame); the dots
 * follow the scroll at most once a frame. Hold a widget (or "Editar") to edit: they jiggle (a transform animation),
 * "−" takes one out, dragging moves one, "+ Widget" lists every one there is, "Pronto" ends. Kept per person,
 * per workspace (`chatPrefs.homeWidgets`).
 */

const HOLD_MS = 500;
/** How wide a card fades where the row cuts it, at most, while it moves. */
const EDGE_FADE = 40;
const LINKS: Record<HomeWidget, string> = {
  decisions: "/org/$orgId/waiting",
  changes: "/org/$orgId/portal",
  working: "/org/$orgId/task-manager",
  agenda: "/org/$orgId/calendar",
  portal: "/org/$orgId/portal",
  review: "/org/$orgId/review",
  deliveries: "/org/$orgId/drive",
  aiUsage: "/org/$orgId/settings/usage",
  whatsapp: "/org/$orgId/whatsapp",
  tasks: "/org/$orgId/issues",
  routines: "/org/$orgId/routines",
};

interface Face {
  account?: string;
  unavailable?: boolean;
  /** Null while it loads: nothing is said until the count arrives, never "0 esperando" (a skeleton instead). */
  number: number | null;
  word: string;
  line: string | null;
  /** Under the line, as the phone mock's widgets: who and when (or what about). */
  sub?: string | null;
  /** Beside them: the piece's own picture, else a letter on a tile (a client's). */
  picture?: string | null;
  mark?: string | null;
}

/** A query's count once it arrives; null while it loads, 0 when it never will (off, or failed). */
function countOf<T>(q: { data: T | undefined; isLoading: boolean }, count: (data: T) => number): number | null {
  if (q.data !== undefined) return count(q.data);
  return q.isLoading ? null : 0;
}

/** What each widget shows, from what the app already reads (no store of its own). */
function useWidgetFaces(shown: readonly HomeWidget[]): Record<HomeWidget, Face | null> {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const askerName = (a: { type: string; id: string } | null) =>
    !a
      ? null
      : a.type === "agent"
        ? shownName(dir.anyAgent(a.id)?.name ?? "")
        : (dir.memberById.get(a.id)?.name ?? null);
  const has = (w: HomeWidget) => shown.includes(w);
  const wa = useWhatsApp(org.id, has("whatsapp"));
  const words = useWords();
  const selected = sessionStore.get(`${STORAGE_KEYS.whatsappNumber}.${me.user.id}.${org.id}`);
  const queue = wa.isError || wa.isPaused ? null : whatsappQueue(wa.data, selected);
  const waiting = useWaitingOnMe(org.id).data?.items;
  // The first decision's piece and who asks: its picture (an approval's own), "Rosa · amanhã 10h".
  const firstApprovalId = waiting?.[0]?.source.approvalId;
  const approval = useApprovals(org.id).data?.find((a) => a.id === firstApprovalId);
  const firstPicture = usePictureUrl(approvalPictureId(approval?.params));
  // The same count as Decisões in the sidebar, on its page and in the phone's tab bar.
  const waitingCount = useDecisionsCount();
  const portalOn = usePortalOn();
  const portalQuery = usePortalOverview(org.id, portalOn && (has("changes") || has("portal")));
  // The clients' latest words for Alterações ("“Verde claro?”", "Ipê · há 1 h"), from the same read as Decisões'.
  const asked = clientChangeRequests(usePortalPipeline(org.id, portalOn && has("changes")).data?.entries)[0];
  const portal = portalQuery.data;
  const workingQuery = useWorkingRuns(org.id, has("working") || has("aiUsage"));
  const weekQuery = useArtifactsWeek(org.id, "agents", has("deliveries"));
  const working = workingQuery.data;
  const reviewsQuery = useVideoReviews(org.id, has("review"));
  const routinesQuery = useRoutines(org.id);
  const missionsQuery = useMissionList(org.id, MISSIONS_WAITING_COUNT, has("tasks"));
  const day = useMemo(() => {
    const from = new Date();
    from.setHours(0, 0, 0, 0);
    return { from: from.toISOString(), to: new Date(from.getTime() + 86_400_000).toISOString() };
  }, []);
  const agendaQuery = useCalendar(org.id, day.from, day.to, has("agenda"));
  const agenda = agendaQuery.data;
  const clients = portal?.clients ?? [];
  const totals = portalTotals(clients);
  const adjusting = clients.filter((c) => c.counts.adjusting > 0);
  const firstWait = waiting?.[0];
  const firstRun = working?.[0];
  const firstEvent = agenda?.events[0];
  const inReview = (reviewsQuery.data ?? []).filter((r) => r.status === "in_review");
  const activeRoutines = (routinesQuery.data ?? []).filter((r) => r.pausedReason === null);
  const time = (iso: string) => new Date(iso).toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" });
  const portalCount = (count: () => number) => countOf(portalQuery, count);
  return {
    decisions: {
      number: waitingCount,
      word: t("places.widgets.waiting"),
      line: firstWait?.question ?? null,
      sub: firstWait
        ? [
            askerName(firstWait.asker),
            approval?.detail.includes(" · ")
              ? approval.detail.split(" · ").pop()
              : relativeTime(t, i18n.language, firstWait.since),
          ]
            .filter(Boolean)
            .join(" · ")
        : null,
      picture: firstPicture,
    },
    changes: {
      number: portalCount(() => adjusting.length),
      word: t("places.widgets.fromClients"),
      line: asked?.note
        ? `“${asked.note.trim()}”`
        : adjusting[0]
          ? (adjusting[0].name ?? portalClientName(adjusting[0].client))
          : null,
      sub: asked
        ? [portalClientName(asked.client), asked.noteAt ? relativeTime(t, i18n.language, asked.noteAt) : null]
            .filter(Boolean)
            .join(" · ")
        : null,
      mark: asked ? portalClientName(asked.client).charAt(0) : null,
    },
    working: {
      number: countOf(workingQuery, (w) => w.length),
      word: t("places.widgets.working"),
      line: firstRun ? (dir.agentById.get(firstRun.agentId)?.name ?? null) : null,
    },
    agenda: {
      number: countOf(agendaQuery, (a) => a.events.length),
      word: t("places.widgets.today"),
      line: firstEvent ? `${firstEvent.allDay ? "" : `${time(firstEvent.start)} · `}${firstEvent.title}` : null,
    },
    portal: {
      number: portalCount(() => totals.open),
      word: t("places.widgets.open"),
      line: clients[0] ? (clients[0].name ?? portalClientName(clients[0].client)) : null,
    },
    review: {
      number: countOf(reviewsQuery, () => inReview.length),
      word: t("places.widgets.toReview"),
      line: inReview[0]?.title ?? null,
    },
    deliveries: {
      // What the agents made in the Drive these seven days, counted on the server (the phone's bars add up to it).
      number: countOf(weekQuery, (days) => days.reduce((a, b) => a + b, 0)),
      word: t("places.widgets.delivered"),
      line: null,
    },
    aiUsage: { number: countOf(workingQuery, (w) => w.length), word: t("places.widgets.working"), line: null },
    whatsapp: {
      number: queue?.count ?? null,
      word: "",
      account: queue?.account,
      unavailable: !queue && !wa.isLoading,
      line: queue ? words.filters.needs_person : null,
    },
    tasks: {
      number: countOf(missionsQuery, (m) => m.counts.waitingYou),
      word: t("places.widgets.waiting"),
      line: null,
    },
    routines: {
      number: countOf(routinesQuery, () => activeRoutines.length),
      word: t("places.widgets.automatic"),
      line: activeRoutines[0]?.name ?? null,
    },
  };
}

function Count({ face, queue }: { face: Face | null; queue: boolean }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLSpanElement>(null);
  useMotionCue(ref, face?.unavailable ? "unknown" : face?.number);
  if (face?.unavailable) return <span className="vd-widget__big">{t("common.queueUnknown")}</span>;
  if (face?.number == null) return <span className="vd-widget__big vd-widget__big--wait" aria-hidden="true" />;
  return (
    <span className="vd-widget__big" ref={ref}>
      <b>{face.number}</b> {queue ? t("common.queueChats", { count: face.number }) : face.word}
    </span>
  );
}

export function HomeWidgets({ queuesOnly = false }: { queuesOnly?: boolean } = {}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const save = useSetChatPrefs(org.id);
  const portalOn = usePortalOn();
  // The clients' changes come from the portal: when its read failed they are unknown, and the widget steps aside rather
  // than say "0 de clientes" (it comes back once a later read works).
  // Editing, the person's whole list (what is saved keeps it).
  const portalUnknown = usePortalOverview(org.id, portalOn).isError;
  const [editing, setEditing] = useState(false);
  const allowed = (w: HomeWidget) => w !== "whatsapp" || !org.hiddenTools?.includes("whatsapp");
  const list: HomeWidget[] = queuesOnly
    ? ["decisions", "whatsapp"]
    : homeWidgetsOf(org.chatPrefs, portalOn).filter(
        (w) => allowed(w) && (editing || !(portalUnknown && w === "changes")),
      );
  const faces = useWidgetFaces(list);
  const [adding, setAdding] = useState(false);
  const [page, setPage] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const hold = useRef<number | null>(null);
  const dragging = useRef<HomeWidget | null>(null);
  const pages = widgetPages(list);
  const put = (next: HomeWidget[]) => save.mutate({ homeWidgets: next });

  // The dots follow the swipe, read once a frame, and so do the edges' fades: a card leaving the row fades out instead of
  // being cut on a hard line. They grow as the row leaves a snap point and are gone once it rests on one, so a page at
  // rest shows its cards whole (written straight to the style: no render per frame).
  useEffect(() => {
    const el = track.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        const w = Math.max(1, el.clientWidth);
        setPage(Math.round(el.scrollLeft / w));
        const into = el.scrollLeft % w;
        const fade = Math.min(EDGE_FADE, into, w - into);
        const end = el.scrollWidth - w - el.scrollLeft;
        el.style.setProperty("--fade-start", `${el.scrollLeft > 0.5 ? fade : 0}px`);
        el.style.setProperty("--fade-end", `${end > 0.5 ? fade : 0}px`);
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, []);
  const goTo = (i: number) =>
    track.current?.scrollTo({
      left: i * track.current.clientWidth,
      behavior:
        typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
          ? "instant"
          : "smooth",
    });
  const startHold = (e: PointerEvent) => {
    if (queuesOnly || editing || e.button !== 0) return;
    hold.current = window.setTimeout(() => setEditing(true), HOLD_MS);
  };
  const endHold = () => {
    if (hold.current) window.clearTimeout(hold.current);
    hold.current = null;
  };

  return (
    <section className="vd-widgets" aria-label={t("places.widgets.title")} data-editing={editing || undefined}>
      {editing && (
        <div className="vd-widgets__bar">
          {/* The words carry the "+" ("+ Widget"): no icon besides, never "+ + Widget". */}
          <Button size="sm" variant="default" onClick={() => setAdding(true)}>
            {t("places.widgets.add")}
          </Button>
          <span className="vd-widgets__hint">{t("places.widgets.dragHint")}</span>
          <Button size="sm" variant="primary" onClick={() => setEditing(false)}>
            {t("places.widgets.done")}
          </Button>
        </div>
      )}
      <div className="vd-widgets__track" ref={track}>
        {pages.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a page is its place in the row
          <div key={i} className="vd-widgets__page">
            {p.map((id) => {
              const face = faces[id];
              const body = (
                <>
                  <span className="vd-widget__label">
                    {!queuesOnly && <i aria-hidden="true" />}
                    {t(`places.widgets.kind.${id}`)}
                  </span>
                  <Count face={face} queue={id === "whatsapp"} />
                  {face?.line && (
                    <span className="vd-widget__item">
                      {face.picture ? (
                        <img className="vd-widget__pic" src={face.picture} alt="" />
                      ) : face.mark ? (
                        <span className="vd-widget__pic vd-widget__pic--mark" aria-hidden="true">
                          {face.mark}
                        </span>
                      ) : null}
                      <span className="vd-widget__words">
                        <span className="vd-widget__line">
                          {face.line}
                          {face.account && <Icon name="chevronRight" size={16} />}
                        </span>
                        {face.sub && <small className="vd-widget__sub">{face.sub}</small>}
                      </span>
                    </span>
                  )}
                </>
              );
              return (
                // biome-ignore lint/a11y/noStaticElementInteractions: holding a widget is a shortcut to Editar (a button below), and dragging reorders only while editing
                <div
                  key={id}
                  className="vd-widget vd-card"
                  data-widget={id}
                  draggable={editing}
                  onDragStart={() => {
                    dragging.current = id;
                  }}
                  onDragOver={(e) => editing && e.preventDefault()}
                  onDrop={() => {
                    const from = dragging.current;
                    dragging.current = null;
                    if (from && from !== id) put(moveWidget(list, from, list.indexOf(id)));
                  }}
                  onPointerDown={startHold}
                  onPointerUp={endHold}
                  onPointerLeave={endHold}
                  onPointerCancel={endHold}
                  onContextMenu={(e) => {
                    if (!queuesOnly && !editing) {
                      e.preventDefault();
                      setEditing(true);
                    }
                  }}
                >
                  {editing ? (
                    <div className="vd-widget__inner">{body}</div>
                  ) : (
                    <Link
                      to={LINKS[id]}
                      params={{ orgId: org.id }}
                      search={face?.account ? { account: face.account, filter: "needs_person" } : undefined}
                      className="vd-widget__inner"
                    >
                      {body}
                    </Link>
                  )}
                  {editing && (
                    <button
                      type="button"
                      className="vd-widget__remove"
                      aria-label={t("places.widgets.remove", { name: t(`places.widgets.kind.${id}`) })}
                      onClick={() => put(toggleWidget(list, id))}
                    >
                      <Icon name="dash" size={14} />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        {pages.length === 0 && (
          <div className="vd-widgets__page">
            <button type="button" className="vd-widget vd-widget--empty vd-card" onClick={() => setAdding(true)}>
              {t("places.widgets.add")}
            </button>
          </div>
        )}
      </div>
      {!queuesOnly && (
        <div className="vd-widgets__foot">
          {pages.length > 1 && (
            <div className="vd-widgets__dots" role="tablist" aria-label={t("places.widgets.pages")}>
              {pages.map((_, i) => (
                <button
                  // biome-ignore lint/suspicious/noArrayIndexKey: a dot is its page's place
                  key={i}
                  type="button"
                  role="tab"
                  aria-selected={i === page}
                  aria-label={t("places.widgets.page", { n: i + 1, count: pages.length })}
                  className="vd-widgets__dot"
                  onClick={() => goTo(i)}
                />
              ))}
            </div>
          )}
          {!editing && (
            <button type="button" className="vd-widgets__edit" onClick={() => setEditing(true)}>
              {t("places.widgets.edit")}
            </button>
          )}
        </div>
      )}
      {adding && (
        <Dialog
          open
          onOpenChange={(o) => !o && setAdding(false)}
          title={t("places.widgets.addTitle")}
          closeLabel={t("common.close")}
          width={520}
        >
          <DialogBody>
            <p className="vd-muted">{t("places.widgets.addHint")}</p>
            <div className="vd-widgets__sheet">
              {widgetChoices(portalOn)
                .filter(allowed)
                .map((id) => {
                  const on = list.includes(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      className="vd-pick vd-card"
                      aria-pressed={on}
                      onClick={() => put(toggleWidget(list, id))}
                    >
                      <span className="vd-pick__icon">
                        <Icon name={WIDGET_ICONS[id] as IconName} size={16} />
                      </span>
                      {on && (
                        <span className="vd-pick__on" aria-hidden="true">
                          <Icon name="check" size={14} />
                        </span>
                      )}
                      <b>{t(`places.widgets.kind.${id}`)}</b>
                      <small>{t(`places.widgets.what.${id}`)}</small>
                    </button>
                  );
                })}
            </div>
          </DialogBody>
        </Dialog>
      )}
    </section>
  );
}
