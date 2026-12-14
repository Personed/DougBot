import {
  ApiError,
  type ConversationSession,
  latestOfChains,
  newClientId,
  type ReportPull,
  runsInChannel,
  sessionTitle,
  useApi,
  useDesktopLatest,
  useMe,
  workingSinceOf,
} from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { formatBytes } from "@talos/client/lib/files";
import {
  Alert,
  Button,
  Composer,
  ComposerFile,
  type ComposerVoice,
  DougMark,
  EmptyState,
  Icon,
  Logo,
  type VoiceNotice,
  type VoiceTake,
} from "@talos/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useAuth } from "@/auth/context";
import { CenteredLayout } from "@/components/AuthLayout";
import { LoadingLine } from "@/components/Loading";
import { signOutByHand } from "@/hooks/useSignOut";
import { RealtimeProvider, useStreams } from "@/realtime/context";
import { type Conversation, ReportTimeline } from "./report-bug/ReportTimeline";
import { ReportTour, useTour } from "./report-bug/ReportTour";
import { TeamNow } from "./report-bug/TeamNow";
import "./report-bug.css";

interface Picked {
  key: string;
  file: File;
  /** An object URL for a picture's thumbnail; null for a video. */
  preview: string | null;
}

/** What the browser records the screen in, the first it can: WebM everywhere but Safari, which writes MP4. */
function recordingType(): { mime: string; ext: string } {
  const choices = [
    { mime: "video/webm;codecs=vp9", ext: "webm" },
    { mime: "video/webm", ext: "webm" },
    { mime: "video/mp4", ext: "mp4" },
  ];
  return choices.find((c) => MediaRecorder.isTypeSupported(c.mime)) ?? { mime: "", ext: "webm" };
}

const canRecord = () =>
  typeof navigator !== "undefined" &&
  typeof navigator.mediaDevices?.getDisplayMedia === "function" &&
  typeof MediaRecorder !== "undefined";

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/**
 * Records the screen until the person stops it here or in the browser's own bar, then hands the video over as a file.
 */
function useScreenRecorder(onDone: (file: File) => void) {
  const [seconds, setSeconds] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);
  const done = useRef(onDone);
  done.current = onDone;

  const recording = seconds !== null;
  useEffect(() => {
    if (!recording) return;
    const tick = window.setInterval(() => setSeconds((s) => (s === null ? s : s + 1)), 1000);
    return () => window.clearInterval(tick);
  }, [recording]);

  // Leaving the page stops a recording in progress, and the browser's sharing with it.
  useEffect(() => () => recorder.current?.stop(), []);

  const start = async () => {
    setFailed(false);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    } catch (error) {
      // Cancelled in the browser's picker: nothing to say.
      if (!(error instanceof DOMException && error.name === "NotAllowedError")) setFailed(true);
      return;
    }
    const type = recordingType();
    const chunks: Blob[] = [];
    const rec = new MediaRecorder(stream, type.mime ? { mimeType: type.mime } : undefined);
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = () => {
      for (const track of stream.getTracks()) track.stop();
      recorder.current = null;
      setSeconds(null);
      const blob = new Blob(chunks, { type: rec.mimeType || "video/webm" });
      if (blob.size > 0) {
        const stamp = new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-");
        done.current(new File([blob], `screen-${stamp}.${type.ext}`, { type: blob.type }));
      }
    };
    // The browser's own "Stop sharing" ends it too.
    stream.getVideoTracks()[0]?.addEventListener("ended", () => {
      if (rec.state !== "inactive") rec.stop();
    });
    recorder.current = rec;
    rec.start(1000);
    setSeconds(0);
  };

  const stop = () => {
    if (recorder.current && recorder.current.state !== "inactive") recorder.current.stop();
  };

  return { recording, seconds: seconds ?? 0, failed, start, stop };
}

/**
 * A file dragged over the page, wherever it is, shows the drop's outline and lands in the report when let go. What a
 * field already took (the box's own drop) isn't added twice.
 */
function useDropAnywhere(onFiles: (files: File[]) => void, off: boolean) {
  const [over, setOver] = useState(false);
  const latest = useRef(onFiles);
  latest.current = onFiles;
  useEffect(() => {
    if (off) return;
    const carriesFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const onOver = (e: DragEvent) => {
      if (!carriesFiles(e)) return;
      e.preventDefault();
      setOver(true);
    };
    // Leaving the window: nothing under the pointer any more.
    const onLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) setOver(false);
    };
    const onDrop = (e: DragEvent) => {
      setOver(false);
      if (!carriesFiles(e) || e.defaultPrevented) return;
      e.preventDefault();
      latest.current([...(e.dataTransfer?.files ?? [])]);
    };
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [off]);
  return over && !off;
}

/**
 * The conversation's sessions, the current one first, as a coding harness's list: each problem is a session of its
 * own ("Nova sessão", docs/adr/doug-0056-conversation-sessions.md), and the agent starts each one fresh. Empty while
 * the conversation never had a second one, or where the server keeps no sessions.
 */
function useReportSessions(conversation: Conversation | null) {
  const api = useApi();
  return useQuery({
    queryKey: ["bug-report-sessions", conversation?.channelId ?? ""],
    queryFn: async () =>
      conversation && api.sessions
        ? (await api.sessions.list(conversation.orgId, conversation.channelId)).sessions
        : [],
    enabled: Boolean(conversation),
    refetchInterval: 30_000,
  });
}

/** "now", "7 min", "3 h": how long ago, as a harness's thread list says it. */
function useAgo() {
  const { i18n } = useTranslation();
  const rel = new Intl.RelativeTimeFormat(i18n.language, { numeric: "auto", style: "narrow" });
  return (iso: string) => {
    const seconds = Math.round((Date.parse(iso) - Date.now()) / 1000);
    const abs = Math.abs(seconds);
    if (abs < 60) return rel.format(0, "second");
    if (abs < 3600) return rel.format(Math.round(seconds / 60), "minute");
    if (abs < 86_400) return rel.format(Math.round(seconds / 3600), "hour");
    return rel.format(Math.round(seconds / 86_400), "day");
  };
}

/** The project's mark in a harness's thread row: the Doug. */
const Monogram = () => <DougMark size={18} className="t3-mono" />;

/**
 * The sessions down the side as a coding harness lists its threads (docs/adr/doug-0064-report-a-bug.md, addendum
 * "the harness's look"): the one the agent is at work in under Working, with its time, the rest under Settled, the
 * newest first. A click opens one.
 */
function ReportSessionList({
  sessions,
  viewing,
  onView,
  working,
  pulls,
}: {
  sessions: ConversationSession[];
  viewing: string | null;
  onView: (session: ConversationSession) => void;
  /** When the agent started on the current session's work; null while it rests. */
  working: number | null;
  pulls: { n: number; url: string }[];
}) {
  const { t } = useTranslation();
  const ago = useAgo();
  const elapsed = useElapsedSince(working);
  const busy = working === null ? [] : sessions.filter((s) => s.current);
  const settled = sessions
    .filter((s) => !busy.includes(s))
    .sort((a, b) => (b.endedAt ?? b.startedAt).localeCompare(a.endedAt ?? a.startedAt));
  const row = (s: ConversationSession, live: boolean) => {
    const key = s.id ?? "first";
    const open = viewing === null ? s.current : viewing === key;
    return (
      <li key={key}>
        <button
          type="button"
          className="t3-thread"
          data-live={live || undefined}
          aria-current={open || undefined}
          onClick={() => onView(s)}
        >
          {live ? (
            <>
              <span className="t3-thread__meta">
                <Monogram />
                <span className="t3-thread__project">TALOSAPP/talos</span>
                <span className="t3-thread__working">
                  <Icon name="spinner" size={14} />
                  {t("bugReport.groupWorking")} {clock(Math.floor(elapsed / 1000))}
                </span>
              </span>
              <span className="t3-thread__name">{sessionTitle(s) ?? t("bugReport.untitled")}</span>
              {pulls.length > 0 && (
                <span className="t3-thread__branch">
                  <Icon name="pullRequest" size={14} />#{pulls.at(-1)?.n}
                </span>
              )}
            </>
          ) : (
            <span className="t3-thread__line">
              <Monogram />
              <span className="t3-thread__name">{sessionTitle(s) ?? t("bugReport.untitled")}</span>
              <span className="t3-thread__when">
                {s.current ? t("bugReport.current") : ago(s.endedAt ?? s.startedAt)}
              </span>
            </span>
          )}
        </button>
      </li>
    );
  };
  return (
    <nav className="t3-groups" aria-label={t("bugReport.sessions")}>
      {busy.length > 0 && (
        <section className="t3-group">
          <h2 className="t3-group__head">
            <span>{t("bugReport.groupWorking")}</span>
            <span className="t3-group__count">{busy.length}</span>
          </h2>
          <ul>{busy.map((s) => row(s, true))}</ul>
        </section>
      )}
      {settled.length > 0 && (
        <section className="t3-group">
          <h2 className="t3-group__head">
            <span>{t("bugReport.groupSettled")}</span>
            <span className="t3-group__count">{settled.length}</span>
          </h2>
          <ul>{settled.map((s) => row(s, false))}</ul>
        </section>
      )}
    </nav>
  );
}

/** Milliseconds since `from`, ticking each second; 0 without one. */
function useElapsedSince(from: number | null): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (from === null) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [from]);
  return from === null ? 0 : Math.max(0, now - from);
}

/** When the agent started on what it does now in this conversation, from its live runs; null while it rests. */
function useWorkingSince(channelId: string): number | null {
  // A number, not the runs: the list redraws only when the start moves.
  const since = useStreams((s) => {
    const starts = runsInChannel(s, channelId)
      .filter((r) => ACTIVE_RUN.has(r.status))
      .map((r) => workingSinceOf(r) ?? 0);
    return starts.length > 0 ? Math.min(...starts) : -1;
  });
  // A run that doesn't say when it started counts from when this page first saw it.
  const seen = useRef<number | null>(null);
  if (since < 0) {
    seen.current = null;
    return null;
  }
  if (since > 0) return since;
  seen.current ??= Date.now();
  return seen.current;
}
const ACTIVE_RUN = new Set(["queued", "running", "waiting_approval", "thinking"]);

/** The list, fed by the conversation's socket for who is at work; outside one (no conversation yet), at rest. */
function LiveSessionList(props: Omit<Parameters<typeof ReportSessionList>[0], "working"> & { channelId: string }) {
  const { channelId, ...rest } = props;
  return <ReportSessionList {...rest} working={useWorkingSince(channelId)} />;
}

/** Takes `?convite=` off the address once it was spent, so a reload or a shared link doesn't carry it. */
function dropInviteFromAddress() {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("convite")) return;
  url.searchParams.delete("convite");
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

/**
 * What runs where, at the card's foot: the site's version and commit, the newest Mac and Windows apps (the same answer
 * the download page reads) and when the Android APK was last published.
 */
function ReportVersions({
  commit,
  version,
  android,
}: {
  commit: string | null;
  version: string | null;
  android: string | null;
}) {
  const { t, i18n } = useTranslation();
  const mac = useDesktopLatest("darwin", "aarch64").data;
  const windows = useDesktopLatest("windows", "x86_64").data;
  const day = new Intl.DateTimeFormat(i18n.language, { day: "numeric", month: "short" });
  const none = t("bugReport.versionUnknown");
  const site = [version, commit ? commit.slice(0, 7) : null].filter(Boolean).join(" · ") || none;
  const rows: {
    key: string;
    icon: "globe" | "computerMac" | "computerWindows" | "phone";
    label: string;
    value: string;
    href?: string;
  }[] = [
    {
      key: "site",
      icon: "globe",
      label: t("bugReport.versionSite"),
      value: site,
      href: commit ? `https://github.com/TALOSAPP/talos/commit/${commit}` : undefined,
    },
    { key: "mac", icon: "computerMac", label: t("bugReport.versionMac"), value: mac?.version ?? none },
    { key: "windows", icon: "computerWindows", label: t("bugReport.versionWindows"), value: windows?.version ?? none },
    {
      key: "android",
      icon: "phone",
      label: t("bugReport.versionAndroid"),
      value: android ? t("bugReport.androidUpdated", { date: day.format(new Date(android)) }) : none,
    },
  ];
  return (
    <div className="t3-card__group">
      <h2 className="t3-card__label">{t("bugReport.versions")}</h2>
      <dl className="t3-versions">
        {rows.map((r) => (
          <div key={r.key} className="t3-versions__row">
            <dt>
              <Icon name={r.icon} size={14} />
              {r.label}
            </dt>
            <dd>
              {r.href ? (
                <a href={r.href} target="_blank" rel="noreferrer">
                  {r.value}
                </a>
              ) : (
                r.value
              )}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** Where a pull request is, as the reporter reads it: open, merged and waiting for the deploy, in production, closed. */
export function pullStage(pr: ReportPull): "open" | "merged" | "deployed" | "closed" | "unknown" {
  if (pr.state === "merged") return pr.deployed ? "deployed" : "merged";
  return pr.state;
}

/**
 * The server's list (every session, with GitHub's state) and what the shown session linked that it doesn't know yet
 * (just posted, or GitHub not asked again), newest first.
 */
export function mergePulls(known: ReportPull[], linked: { n: number; url: string }[]): ReportPull[] {
  const have = new Set(known.map((p) => p.number));
  const fresh = linked
    .filter((p) => !have.has(p.n))
    .map(
      (p): ReportPull => ({
        number: p.n,
        url: p.url,
        title: null,
        state: "unknown",
        mergedAt: null,
        deployed: null,
        linkedAt: new Date().toISOString(),
      }),
    );
  return [...fresh, ...known];
}

/**
 * `/reportabug` (docs/adr/doug-0064-report-a-bug.md): the person writes what broke, or says it in a voice message
 * recorded and sent as in a chat, and adds pictures, a video or a recording of their screen, dropped anywhere on the page. Sent, they
 * join the bug reports' workspace, the files go to their DM with its agent and the report is posted there (as a
 * voice message when they spoke, its words made out by the server, ADR 0100). The conversation then shows on this
 * page, the agent already at work in it: the person never sees the workspace, and coming back finds it here.
 */
export function ReportBugPage() {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const queryClient = useQueryClient();
  const desk = useQuery({ queryKey: ["bug-report-desk"], queryFn: () => api.system.bugReportDesk() });
  // `?convite=`: a partner developer's invitation (addendum "by invitation"), spent on whoever is signed in.
  const [invite] = useState(() =>
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("convite"),
  );
  const claim = useMutation({
    // An invitation first, when the address has one; else, or when it is spent or unknown, the open door
    // (addendum "open to anyone"): only someone revoked stays out.
    mutationFn: async (token: string | null) => {
      if (token) {
        try {
          return await api.system.claimBugInvite(token);
        } catch (error) {
          const code = error instanceof ApiError ? error.code : null;
          if (code !== "bug_report.invite_used" && code !== "bug_report.invite_invalid") throw error;
        }
      }
      return api.system.enterBugDesk();
    },
    onSuccess: async () => {
      dropInviteFromAddress();
      await queryClient.invalidateQueries({ queryKey: ["bug-report-desk"] });
    },
  });
  const outside = desk.data ? !desk.data.member : false;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the page knows the person is outside
  useEffect(() => {
    if (outside && claim.isIdle) claim.mutate(invite);
  }, [invite, outside]);
  const tour = useTour(Boolean(desk.data?.member));
  const [text, setText] = useState("");
  const [files, setFiles] = useState<Picked[]>([]);
  const [notice, setNotice] = useState<VoiceNotice | null>(null);
  const [sent, setSent] = useState(0);
  const [opened, setOpened] = useState<Conversation | null>(null);
  /** The earlier session being read (its id, `first` for the first); null: the current one. */
  const [viewing, setViewing] = useState<string | null>(null);
  /** The pull requests the shown session's agent linked, for the header. */
  const [pulls, setPulls] = useState<{ n: number; url: string }[]>([]);
  /** On a phone, the sessions open over the page. */
  const [side, setSide] = useState(false);
  /** The panel on the right (repository, pull requests, who reported), as a harness's; open on a wide screen. */
  const [panel, setPanel] = useState(
    () => typeof window === "undefined" || !window.matchMedia || window.matchMedia("(min-width: 1101px)").matches,
  );
  const me = useMe().data?.user;
  const auth = useAuth();
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);
  /** Sair: out of the account, then back to this page, which asks for a sign-in and returns here after it. */
  const leave = async () => {
    setLeaving(true);
    try {
      await signOutByHand(auth, queryClient);
      await navigate({ to: "/reportabug" });
    } finally {
      setLeaving(false);
    }
  };

  const add = (more: File[]) => {
    setFiles((now) => [
      ...now,
      ...more.map((file) => ({
        key: newClientId(),
        file,
        preview: file.type.startsWith("image/") ? URL.createObjectURL(file) : null,
      })),
    ]);
  };
  const remove = (picked: Picked) => {
    if (picked.preview) URL.revokeObjectURL(picked.preview);
    setFiles((now) => now.filter((f) => f.key !== picked.key));
  };
  const screen = useScreenRecorder((file) => add([file]));

  const send = useMutation({
    /** `take`: a voice recording sent as it is in a chat, the moment its Send is pressed; null: the words alone. */
    mutationFn: async (take: VoiceTake | null) => {
      const opened = await api.system.openBugReport();
      // Writing in an earlier session goes on with it, as a harness's thread: it becomes the current one again first.
      if (earlier && shownSession && api.sessions)
        await api.sessions.reopen(opened.orgId, opened.channelId, shownSession.id ?? "first");
      const attachments: string[] = [];
      setSent(0);
      for (const picked of files) {
        const uploaded = await api.artifacts.upload(opened.orgId, picked.file, { channelId: opened.channelId });
        attachments.push(uploaded.id);
        setSent((n) => n + 1);
      }
      const body = text.trim();
      if (take) {
        // One message carries the voice, the words typed beside it and the files; the agent reads what was said.
        await api.voice.send(opened.orgId, opened.channelId, {
          blob: take.blob,
          durationMs: take.durationMs,
          peaks: take.peaks,
          clientId: newClientId(),
          language: i18n.language,
          text: body || null,
          attachments,
        });
      } else {
        await api.chat.post(opened.orgId, opened.channelId, { body, clientId: newClientId(), attachments });
      }
      return opened;
    },
    // The report stays on this page: the box empties, and the conversation under the title shows it at once.
    onSuccess: (done) => {
      for (const f of files) if (f.preview) URL.revokeObjectURL(f.preview);
      setFiles([]);
      setText("");
      setOpened({ orgId: done.orgId, channelId: done.channelId });
      setViewing(null);
      void queryClient.invalidateQueries({ queryKey: ["bug-report-messages", done.channelId] });
      void queryClient.invalidateQueries({ queryKey: ["bug-report-sessions", done.channelId] });
    },
  });
  const conversation: Conversation | null =
    opened ?? (desk.data?.channelId ? { orgId: desk.data.workspace.id, channelId: desk.data.channelId } : null);
  const sessions = useReportSessions(conversation);
  const pullsQuery = useQuery({
    queryKey: ["bug-report-pulls"],
    queryFn: () => api.system.bugReportPulls(),
    // A member reads it before the first report too: the panel's versions come with it.
    enabled: Boolean(conversation || desk.data?.member),
    refetchInterval: 60_000,
  });
  const pullsKey = pulls.map((p) => p.n).join(",");
  // A pull request newly linked in the conversation: ask the server again, for its state on GitHub.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the numbers are what changes
  useEffect(() => {
    if (pullsKey) void queryClient.invalidateQueries({ queryKey: ["bug-report-pulls"] });
  }, [pullsKey]);
  const allPulls = mergePulls(pullsQuery.data?.pulls ?? [], pulls);
  const list = latestOfChains(sessions.data ?? []);
  const current = list.find((s) => s.current) ?? null;
  const shownSession = viewing === null ? current : (list.find((s) => (s.id ?? "first") === viewing) ?? current);
  const earlier = shownSession !== null && !shownSession.current;
  const afterSession = async () => {
    setViewing(null);
    setSide(false);
    if (!conversation) return;
    await queryClient.invalidateQueries({ queryKey: ["bug-report-sessions", conversation.channelId] });
    await queryClient.invalidateQueries({ queryKey: ["bug-report-messages", conversation.channelId] });
  };
  // "Nova sessão": the next report starts on an empty page, and the agent starts fresh on it.
  const fresh = useMutation({
    mutationFn: async () => {
      if (conversation && api.sessions) await api.sessions.start(conversation.orgId, conversation.channelId);
    },
    onSuccess: afterSession,
  });
  const busy = send.isPending;
  const dropping = useDropAnywhere(add, busy || !desk.data || earlier);

  if (desk.isPending) {
    return (
      <CenteredLayout narrow>
        <LoadingLine />
      </CenteredLayout>
    );
  }
  if (!desk.data) {
    return (
      <CenteredLayout narrow>
        <EmptyState icon="alert" title={t("bugReport.closedTitle")}>
          {t("bugReport.closedText")}
        </EmptyState>
      </CenteredLayout>
    );
  }

  if (outside) {
    const code = claim.error instanceof ApiError ? claim.error.code : null;
    const checking = claim.isIdle || claim.isPending;
    return (
      <CenteredLayout narrow>
        {checking ? (
          <div className="t3-gate">
            <LoadingLine />
            <p>{t("bugReport.inviteChecking")}</p>
          </div>
        ) : (
          <EmptyState
            icon="lock"
            title={t(
              code === "bug_report.invite_used"
                ? "bugReport.inviteUsed"
                : code === "bug_report.invite_invalid"
                  ? "bugReport.inviteInvalid"
                  : "bugReport.inviteOnlyTitle",
            )}
          >
            <p>{claim.isError && !code ? errorText(t, claim.error, i18n.language) : t("bugReport.inviteOnlyText")}</p>
            {me && (
              <p className="t3-gate__who">
                {t("bugReport.signedInAs", { email: me.email })}{" "}
                <Button type="button" size="sm" variant="ghost" disabled={leaving} onClick={() => void leave()}>
                  {t("auth.signOut")}
                </Button>
              </p>
            )}
          </EmptyState>
        )}
      </CenteredLayout>
    );
  }

  const { agent } = desk.data;
  // A new session is worth starting once the current one has something in it (or the conversation never had one).
  const canStartFresh = Boolean(conversation && api.sessions) && (current === null || current.messages > 0 || earlier);
  const something = text.trim().length > 0 || files.length > 0;
  const submit = () => {
    if (something && !busy && !screen.recording) send.mutate(null);
  };
  const voice: ComposerVoice | undefined = desk.data.voice
    ? {
        scope: "reportabug",
        // As in a chat: the recording goes the moment it is sent, with whatever is typed and attached.
        onTake: (recorded) => {
          setNotice(null);
          if (!busy && !screen.recording) send.mutate(recorded);
        },
        onNotice: (said) => setNotice(said === "deleted" ? null : said),
        labels: {
          record: t("voice.record"),
          recording: t("voice.recording"),
          pause: t("voice.pause"),
          resume: t("voice.resume"),
          discard: t("voice.discard"),
          send: t("voice.send"),
          listen: t("voice.listen"),
          stopListening: t("voice.stopListening"),
          keys: t("voice.keys"),
          keysHold: t("voice.keysHold"),
          keysPaused: t("voice.keysPaused"),
          left: (seconds) => t("voice.left", { seconds }),
          askDiscard: t("voice.askDiscard"),
          askDelete: t("voice.askDelete"),
          askKeep: t("voice.askKeep"),
        },
      }
    : undefined;
  const chips =
    files.length > 0
      ? files.map((f) => (
          <ComposerFile
            key={f.key}
            name={f.file.name}
            icon="video"
            preview={f.preview ?? undefined}
            detail={formatBytes(i18n.language, f.file.size)}
            status={busy ? "uploading" : "done"}
            removeLabel={t("bugReport.remove", { name: f.file.name })}
            onRemove={() => remove(f)}
          />
        ))
      : undefined;
  // What the session is about: its summary's title or its first words; a fresh one is a new session.
  const fresh0 = current !== null && current.messages === 0 && !earlier;
  const title =
    (shownSession && sessionTitle(shownSession)) ||
    (fresh0 || !conversation ? t("bugReport.newSession") : t("bugReport.title"));
  const showTimeline = conversation !== null && !fresh0;

  const sessionList = list.length > 0 && conversation && (
    <LiveSessionList
      channelId={conversation.channelId}
      sessions={list}
      viewing={viewing}
      pulls={pulls}
      onView={(picked) => {
        setViewing(picked.current ? null : (picked.id ?? "first"));
        setSide(false);
      }}
    />
  );

  const layout = (
    <div className="t3" data-side={side || undefined} data-panel={panel || undefined}>
      <aside className="t3-side">
        <div className="t3-side__top">
          <Logo size={20} />
          <span className="t3-side__brand">{t("bugReport.title")}</span>
        </div>
        <button
          type="button"
          className="t3-side__new"
          disabled={!canStartFresh || busy || fresh.isPending}
          onClick={() => (earlier ? setViewing(null) : fresh.mutate())}
        >
          <Icon name="pen" size={16} />
          <span>{t("bugReport.newSession")}</span>
        </button>
        <div className="t3-side__list">{sessionList}</div>
        {desk.data?.member && <TeamNow agentName={desk.data.agent.name} />}
        {me && (
          <div className="t3-side__me">
            <span className="t3-side__avatar" aria-hidden="true">
              {(me.name || me.email).slice(0, 1).toUpperCase()}
            </span>
            <span className="t3-side__who">
              <span className="t3-side__name">{me.name}</span>
              <span className="t3-side__email">{me.email}</span>
            </span>
            <button
              type="button"
              className="t3-icon"
              aria-label={t("auth.signOut")}
              title={t("auth.signOut")}
              disabled={leaving}
              onClick={() => void leave()}
            >
              <Icon name="power" size={16} />
            </button>
          </div>
        )}
      </aside>
      {side && (
        <button type="button" className="t3-scrim" aria-label={t("common.close")} onClick={() => setSide(false)} />
      )}
      <main className="t3-main" data-dragging={dropping || undefined}>
        <header className="t3-head">
          <button
            type="button"
            className="t3-icon t3-head__menu"
            aria-label={t("bugReport.sessions")}
            onClick={() => setSide(true)}
          >
            <Icon name="sidebar" size={16} />
          </button>
          <span className="t3-crumb">
            <Monogram />
            <span className="t3-crumb__project">TALOSAPP/talos</span>
          </span>
          <span className="t3-crumb__sep" aria-hidden="true">
            /
          </span>
          <h1 className="t3-head__title">{title}</h1>
          <button
            type="button"
            className="t3-icon"
            aria-label={t("bugReport.tour.open")}
            title={t("bugReport.tour.open")}
            onClick={tour.show}
          >
            <Icon name="question" size={16} />
          </button>
          <button
            type="button"
            className="t3-icon t3-head__panel"
            aria-label={t("bugReport.panel")}
            aria-pressed={panel}
            onClick={() => setPanel((on) => !on)}
          >
            <Icon name="sidebar" size={16} />
          </button>
        </header>
        <div className="t3-scroll">
          {showTimeline && conversation ? (
            <ReportTimeline
              key={shownSession ? (shownSession.id ?? "first") : "all"}
              conversation={conversation}
              session={shownSession}
              agentName={agent.name}
              onPulls={setPulls}
            />
          ) : (
            <div className="t3-hero">
              <h2>{t("bugReport.emptyTitle")}</h2>
              <p>{t("bugReport.emptyText", { name: agent.name })}</p>
            </div>
          )}
        </div>
        <footer className="t3-dock">
          {earlier && (
            <div className="t3-earlier">
              <p>{t("bugReport.earlier")}</p>
              <div className="ac-acts">
                <Button type="button" size="sm" onClick={() => setViewing(null)}>
                  {t("bugReport.backToCurrent")}
                </Button>
              </div>
            </div>
          )}

          <div className="t3-composer">
            <Composer
              value={text}
              onChange={setText}
              onSend={submit}
              label={t("bugReport.title")}
              placeholder={t(showTimeline ? "bugReport.askMore" : "bugReport.ask")}
              sendLabel={t("bugReport.send")}
              attachLabel={t("bugReport.attach")}
              plusLabel={t("bugReport.attach")}
              onFiles={add}
              attachments={chips}
              canSendEmpty={files.length > 0}
              sendBlocked={busy || screen.recording}
              disabled={busy}
              voice={voice}
            />
            <div className="t3-composer__extras">
              {canRecord() &&
                (screen.recording ? (
                  <button type="button" className="t3-chip" data-tone="danger" onClick={screen.stop}>
                    <Icon name="stop" size={14} />
                    {t("bugReport.stop", { time: clock(screen.seconds) })}
                  </button>
                ) : (
                  <button type="button" className="t3-chip" disabled={busy} onClick={() => void screen.start()}>
                    <Icon name="video" size={14} />
                    {t("bugReport.record")}
                  </button>
                ))}
              <span className="t3-chip t3-chip--still">
                <Icon name="brainClaudeCode" size={14} />
                {agent.name}
              </span>
            </div>
          </div>
          <p className="t3-dock__hint" aria-live="polite">
            {busy && files.length > 0 && sent < files.length
              ? t("bugReport.sending", { done: sent, total: files.length })
              : t("bugReport.dropAnywhere")}
          </p>
          {screen.failed && <Alert>{t("bugReport.recordFailed")}</Alert>}
          {notice && <Alert>{t(notice === "blocked" ? "voice.blockedWeb" : `voice.${notice}`)}</Alert>}
          {send.isError && <Alert>{errorText(t, send.error, i18n.language)}</Alert>}

          {fresh.isError && <Alert>{errorText(t, fresh.error, i18n.language)}</Alert>}
        </footer>
        {dropping && (
          <div className="t3-drop" aria-hidden="true">
            <span>{t("bugReport.dropHere")}</span>
          </div>
        )}
      </main>
      <aside className="t3-panel" aria-label={t("bugReport.panel")}>
        <div className="t3-card">
          <div className="t3-card__group">
            <a className="t3-row" href="https://github.com/TALOSAPP/talos" target="_blank" rel="noreferrer">
              <Icon name="repo" size={16} />
              <span className="t3-row__text">{t("bugReport.repository")}</span>
              <Icon name="external" size={14} />
            </a>
            <span className="t3-row">
              <Icon name="brainClaudeCode" size={16} />
              <span className="t3-row__text">{agent.name} · Claude Code</span>
            </span>
          </div>
          <div className="t3-card__group">
            <h2 className="t3-card__label">{t("bugReport.myPulls")}</h2>
            {allPulls.length === 0 ? (
              <p className="t3-card__empty">{t("bugReport.noPulls")}</p>
            ) : (
              <ul className="t3-pulls">
                {allPulls.map((pr) => {
                  const stage = pullStage(pr);
                  return (
                    <li key={pr.number}>
                      <a className="t3-row t3-pull" href={pr.url} target="_blank" rel="noreferrer">
                        <Icon name={stage === "open" ? "pullRequest" : "merge"} size={16} />
                        <span className="t3-row__text">
                          <span className="t3-pull__num">{t("bugReport.pullRequest", { n: pr.number })}</span>
                          {pr.title && <span className="t3-pull__title">{pr.title}</span>}
                          <span className="t3-pull__stage" data-stage={stage}>
                            {t(`bugReport.pullStage.${stage}`)}
                          </span>
                        </span>
                      </a>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {me && (
            <div className="t3-card__group">
              <span className="t3-row">
                <Icon name="person" size={16} />
                <span className="t3-row__text">
                  {t("bugReport.reportedBy")} <strong>{me.name}</strong>
                </span>
              </span>
            </div>
          )}
          <ReportVersions
            commit={pullsQuery.data?.commit ?? null}
            version={pullsQuery.data?.version ?? null}
            android={pullsQuery.data?.androidUpdatedAt ?? null}
          />
        </div>
      </aside>
      {tour.open && <ReportTour agentName={agent.name} onClose={tour.done} />}
    </div>
  );
  return conversation ? <RealtimeProvider orgId={conversation.orgId}>{layout}</RealtimeProvider> : layout;
}
