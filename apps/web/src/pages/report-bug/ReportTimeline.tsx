import {
  type ArtifactRef,
  type ConversationSession,
  type LiveRun,
  type LiveStep,
  type Message,
  type RunPlanItem,
  runsInChannel,
  useApi,
  workingSinceOf,
} from "@talos/client";
import { artifactRefs } from "@talos/client/lib/artifacts";
import { formatDuration, stepPhrase, toolItemsLive, toolPhrase, waitStep } from "@talos/client/lib/work";
import { Icon } from "@talos/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Markdown } from "@/lib/markdown";
import { useChannelEvents, useChannelRealtime, useStreams } from "@/realtime/context";

/*
 * `/reportabug`'s timeline, as a coding agent's harness shows one (docs/adr/doug-0064-report-a-bug.md, addendum
 * 2026-11-23 "a harness"): the person's messages, the agent's answers, and while it works its work log live: each of
 * its computer brain's own steps (`agent.step`), the commands it ran with what they printed (`agent.tool`,
 * `agent.tool.output`), its plan (`agent.plan`) and its answer as it is written (`agent.draft`). None of that is stored
 * but the plan; a saved answer says how long it worked and in how many steps (`meta.work`).
 */

/** The page's pace when the socket is quiet: new messages arrive by it, this only catches what it missed. */
const FALLBACK_POLL_MS = 15_000;

export interface Conversation {
  orgId: string;
  channelId: string;
}

/** The pull requests an agent's messages link to, by number, oldest first: what the session got fixed. */
const PULL_LINK = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/g;
export function pullRequestsIn(messages: Message[]): { n: number; url: string }[] {
  const found = new Map<number, string>();
  for (const m of messages) {
    if (m.author.type !== "agent") continue;
    for (const hit of m.body.matchAll(PULL_LINK)) {
      const n = Number(hit[1]);
      if (!found.has(n)) found.set(n, hit[0]);
    }
  }
  return [...found].map(([n, url]) => ({ n, url }));
}

/**
 * Where a command ran, out of what the reporter reads: the agent's folders on its computer become `~`. The server
 * already masks credentials in commands; a computer's own paths are no business of whoever reports.
 */
export function tidyCommand(text: string): string {
  return text
    .replace(/(?:\/home|\/root|\/Users)\/[^\s'"`]*?(?=\/talos(?:[/\s'"`]|$))/g, "~")
    .replace(/(?:\/home|\/root|\/Users)(?:\/[^\s'"`]+)?/g, "~");
}

const ACTIVE = new Set(["queued", "running", "waiting_approval", "thinking"]);
const isActive = (run: LiveRun) => ACTIVE.has(run.status);

/** One of the computer brain's own steps, as it came: its words before a call, or the call's name. */
interface TrailStep {
  key: string;
  at: number;
  step: LiveStep;
}

const sameStep = (a: LiveStep | undefined, b: LiveStep) => a?.said === b.said && a?.tool === b.tool;

/**
 * The steps a run's computer brain told one by one (`LiveRun.step` holds only the latest): kept here, by run, in the
 * order they came, so the work log lists them all as a harness does.
 */
function useStepTrail(runs: LiveRun[]): Record<string, TrailStep[]> {
  const [trail, setTrail] = useState<Record<string, TrailStep[]>>({});
  useEffect(() => {
    setTrail((now) => {
      let next = now;
      for (const run of runs) {
        const step = run.step;
        if (!step || (!step.said && !step.tool)) continue;
        const kept = next[run.runId] ?? [];
        if (sameStep(kept.at(-1)?.step, step)) continue;
        next = {
          ...next,
          [run.runId]: [...kept, { key: `${run.runId}:${kept.length}`, at: Date.now(), step }],
        };
      }
      return next;
    });
  }, [runs]);
  return trail;
}

/** Seconds since `from`, ticking every second while mounted. */
function useElapsed(from: number | undefined): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);
  return from ? Math.max(0, now - from) : 0;
}

function PlanList({ plan }: { plan: RunPlanItem[] }) {
  const { t } = useTranslation();
  return (
    <div className="harness__plan">
      <span className="harness__label">{t("bugReport.plan")}</span>
      <ul>
        {plan.map((item) => (
          <li key={item.text} data-state={item.state}>
            <Icon name={item.state === "done" ? "check" : item.state === "now" ? "spinner" : "dash"} size={14} />
            <span>{item.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A run at work: the time it has taken, its plan, every step so far, and its answer as it is written. */
function LiveWorkLog({ run, trail, agentName }: { run: LiveRun; trail: TrailStep[]; agentName: string }) {
  const { t, i18n } = useTranslation();
  const elapsed = useElapsed(workingSinceOf(run));
  const startedAt = new Map((run.work ?? []).flatMap((w) => (w.kind === "call" ? [[w.id, w.since ?? 0]] : [])));
  const calls = toolItemsLive(run.work ?? []).flatMap((item) =>
    item.kind === "call" ? [{ key: item.key, at: startedAt.get(item.key) ?? 0, line: item.line }] : [],
  );
  type Row =
    | { kind: "step"; key: string; at: number; step: LiveStep }
    | { kind: "call"; key: string; at: number; line: (typeof calls)[number]["line"] };
  const rows: Row[] = [
    ...trail.map((s) => ({ kind: "step" as const, key: s.key, at: s.at, step: s.step })),
    ...calls.map((c) => ({ kind: "call" as const, ...c })),
  ].sort((a, b) => a.at - b.at);
  return (
    <section className="harness__work" aria-live="polite" aria-label={t("bugReport.working", { name: agentName })}>
      <p className="harness__status">
        <Icon name="spinner" size={14} />
        <span>{t("bugReport.workingFor", { name: agentName, time: formatDuration(t, Math.max(1000, elapsed)) })}</span>
        <span className="harness__muted">{waitStep(t, run.work, run.step)}</span>
      </p>
      {run.plan && run.plan.length > 0 && <PlanList plan={run.plan} />}
      {rows.length > 0 && (
        <ol className="harness__steps">
          {rows.map((row) =>
            row.kind === "step" ? (
              <li key={row.key} className="harness__step">
                {row.step.said ? (
                  <span className="harness__said">{row.step.said}</span>
                ) : (
                  <>
                    <Icon name="check" size={14} />
                    <span>{stepPhrase(t, { tool: row.step.tool ?? "" }, i18n.language)}</span>
                  </>
                )}
              </li>
            ) : (
              <li key={row.key} className="harness__step" data-state={row.line.state}>
                <Icon
                  name={row.line.state === "run" ? "spinner" : row.line.state === "fail" ? "alert" : "code"}
                  size={14}
                />
                <span>{toolPhrase(t, row.line, i18n.language)}</span>
                {row.line.input && <code className="harness__cmd">{tidyCommand(row.line.input)}</code>}
                {row.line.output && row.line.output.length > 0 && (
                  <details className="harness__output">
                    <summary>{t("bugReport.output")}</summary>
                    <pre>{tidyCommand(row.line.output.map((o) => o.text).join(""))}</pre>
                  </details>
                )}
              </li>
            ),
          )}
        </ol>
      )}
      {run.draft && run.draft.text.trim() !== "" && (
        <div className="harness__answer">
          <Markdown source={run.draft.text} variant="message" />
        </div>
      )}
    </section>
  );
}

/**
 * The files on a message, as the reporter needs them (addendum "by invitation"): the agent's screenshots proving a fix
 * and the person's own, shown whole in the conversation (a click opens the full picture), a video with its player, any
 * other file as a link. Read from the file's own details: this page has no workspace around it to draw the chat's cards.
 */
function ReportFiles({ orgId, refs }: { orgId: string; refs: ArtifactRef[] }) {
  return (
    <div className="harness__files">
      {refs.map((ref) => (
        <ReportFile key={`${ref.id}@${ref.version ?? 0}`} orgId={orgId} fileRef={ref} />
      ))}
    </div>
  );
}

function ReportFile({ orgId, fileRef }: { orgId: string; fileRef: ArtifactRef }) {
  const { t } = useTranslation();
  const api = useApi();
  const file = useQuery({
    queryKey: ["bug-report-file", orgId, fileRef.id, fileRef.version ?? null],
    queryFn: () => api.artifacts.get(orgId, fileRef.id, fileRef.version),
    enabled: !fileRef.deleted,
    staleTime: Number.POSITIVE_INFINITY,
  });
  const a = file.data;
  if (fileRef.deleted || file.isError) return null;
  if (!a) return <span className="harness__file harness__file--loading" aria-hidden="true" />;
  const content = a.content.kind === "file" ? a.content : null;
  const name = content?.name ?? a.title;
  const type = content?.contentType ?? "";
  const version = a.shownVersion;
  if (type.startsWith("image/")) {
    const full = api.artifacts.pictureUrl(orgId, a.id, { version, size: "view" });
    return (
      <a className="harness__file harness__file--image" href={full} target="_blank" rel="noreferrer">
        <img
          src={full}
          alt={t("bugReport.pictureAlt", { name })}
          width={content?.width}
          height={content?.height}
          loading="lazy"
        />
      </a>
    );
  }
  if (type.startsWith("video/")) {
    return (
      // biome-ignore lint/a11y/useMediaCaption: a screen recording, its words are in the conversation
      <video
        className="harness__file harness__file--video"
        src={api.artifacts.fileUrl(orgId, a.id, { version })}
        controls
        preload="metadata"
      />
    );
  }
  return (
    <a
      className="harness__file harness__file--other"
      href={api.artifacts.fileUrl(orgId, a.id, { version })}
      target="_blank"
      rel="noreferrer"
    >
      <Icon name="file" size={16} />
      <span>{name}</span>
    </a>
  );
}

function TimelineMessage({ message, agentName, orgId }: { message: Message; agentName: string; orgId: string }) {
  const { t } = useTranslation();
  const mine = message.author.type === "person";
  const files = Array.isArray(message.meta?.artifacts) ? message.meta.artifacts.length : 0;
  const voice = Boolean(message.meta?.voice);
  const work = message.meta?.work as { steps?: number; durationMs?: number | null } | undefined;
  return (
    <article className="harness__message" data-mine={mine || undefined}>
      {!mine && <span className="harness__author">{agentName}</span>}
      {!mine && typeof work?.steps === "number" && work.steps > 0 && (
        <p className="harness__worked">
          <Icon name="checks" size={14} />
          {t("bugReport.worked", {
            time: formatDuration(t, Math.max(1000, work.durationMs ?? 0)),
            steps: work.steps,
          })}
        </p>
      )}
      {message.body.trim() !== "" ? (
        <Markdown source={message.body} variant="message" />
      ) : (
        voice && <p className="harness__muted">{t("voice.word")}</p>
      )}
      {files > 0 && <ReportFiles orgId={orgId} refs={artifactRefs(message.meta ?? undefined)} />}
    </article>
  );
}

/**
 * One session of the person's conversation with the agent: the current one live (its socket, its work log), an
 * earlier one as it was. `onPulls` hands the pull requests up to the header.
 */
export function ReportTimeline({
  conversation,
  session,
  agentName,
  onPulls,
}: {
  conversation: Conversation;
  /** Null: the conversation never had a second session, so it is all one. */
  session: ConversationSession | null;
  agentName: string;
  onPulls: (pulls: { n: number; url: string }[]) => void;
}) {
  const { t } = useTranslation();
  const api = useApi();
  const qc = useQueryClient();
  const { orgId, channelId } = conversation;
  const live = session === null || session.current;
  useChannelRealtime(orgId, channelId, live);
  const messagesKey = ["bug-report-messages", channelId, session ? (session.id ?? "first") : "all"];
  // A message posted, changed or gone: read the session again (the socket says it; the poll only catches up).
  useChannelEvents(channelId, live, (event) => {
    if (event.type.startsWith("message.")) void qc.invalidateQueries({ queryKey: ["bug-report-messages", channelId] });
    if (event.type === "conversation.session")
      void qc.invalidateQueries({ queryKey: ["bug-report-sessions", channelId] });
  });
  const messages = useQuery({
    queryKey: messagesKey,
    queryFn: async () =>
      session && api.sessions
        ? (await api.sessions.messages(orgId, channelId, session.id ?? "first")).messages
        : api.chat.messages(orgId, channelId, { limit: 100 }),
    refetchInterval: live ? FALLBACK_POLL_MS : false,
  });
  const runs = useStreams((s) => runsInChannel(s, channelId).filter(isActive));
  const trail = useStepTrail(runs);
  const shown = [...(messages.data ?? [])]
    .filter((m) => m.threadId === null && (m.body.trim() !== "" || m.meta?.voice || m.meta?.artifacts))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const pulls = pullRequestsIn(shown);
  const pullsKey = pulls.map((p) => p.n).join(",");
  const report = useRef(onPulls);
  report.current = onPulls;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pulls change only when their numbers do
  useEffect(() => report.current(pulls), [pullsKey]);
  const working = live ? runs : [];
  const end = useRef<HTMLDivElement>(null);
  const growth = `${shown.at(-1)?.id ?? ""}:${working.map((r) => `${r.runId}:${(trail[r.runId] ?? []).length}:${r.work?.length ?? 0}:${r.draft?.text.length ?? 0}`).join("|")}`;
  // Follows the work as it grows, as a harness does.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `growth` is what moves the end
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [growth]);
  return (
    <section className="harness__timeline" aria-label={t("bugReport.conversation", { name: agentName })}>
      {shown.map((m) => (
        <TimelineMessage key={m.id} message={m} agentName={agentName} orgId={orgId} />
      ))}
      {working.map((run) => (
        <LiveWorkLog key={run.runId} run={run} trail={trail[run.runId] ?? []} agentName={agentName} />
      ))}
      <div ref={end} />
    </section>
  );
}
