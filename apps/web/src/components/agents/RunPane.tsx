import type { Agent, StepOutcome } from "@talos/client";
import { approvalWaitsIn, runsAtWork, useApprovals, useArtifact, useArtifacts } from "@talos/client";
import { approvalForCall, asOfNow } from "@talos/client/lib/approval-card";
import { layWords } from "@talos/client/lib/lay-words";
import { planNext } from "@talos/client/lib/run-plan";
import { shownName } from "@talos/client/lib/shown-name";
import { simpleScreens } from "@talos/client/lib/simple-mode";
import { formatDuration, toolItemsLive, toolPhrase } from "@talos/client/lib/work";
import { type SheetPreview, sheetLocale } from "@talos/live/spreadsheet";
import { Button, Icon, type IconName, Segmented, useMotionCue } from "@talos/ui";
import type { TFunction } from "i18next";
import { lazy, type ReactNode, Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ArtifactCard } from "@/components/artifacts/ArtifactCard";
import { DetailsLink } from "@/components/details-link";
import { relocalize } from "@/components/live/live-cover-helpers";

const LazyLiveCover = lazy(() => import("@/components/live/LiveCover").then((m) => ({ default: m.LiveCover })));
const LazyAgentMailPane = lazy(() => import("@/pages/agent/AgentInbox").then((m) => ({ default: m.AgentMailPane })));
const LazyAgentScreenLive = lazy(() => import("./AgentScreenLive").then((m) => ({ default: m.AgentScreenLive })));

import { useOrg } from "@/components/org-context";
import { useStopRun } from "@/components/StopRun";
import { useAgentPresence } from "@/hooks/usePresence";
import { useMailTab } from "@/pages/agent/agent-inbox-state";
import { useStreams } from "@/realtime/context";

export type RunPaneTab = "now" | "screen" | "files" | "mail" | "settings";
type Tab = RunPaneTab;

/**
 * The conversation's right glass pane (docs/adr/doug-0055-redesign-vidro.md): Agora, the run at work here, its steps as
 * a timeline in lay words (doug-0046's `toolPhrase`, simple screens unless the person asked for technical), Parar and
 * Dar uma ideia; with nothing at work, the agent's own page (`idle`). Tela: the agent's computer, as the side column
 * already showed it (`screen`). Arquivos: what this conversation made. E-mail: the agent's own mailbox
 * (docs/adr/doug-0134-agent-mailbox.md), for who manages it on a server with agent mailboxes. Ajustes: the agent's own
 * page (`settings`), for who may see it, so a DM has one pane for what the agent does and how it is set up instead of
 * a second panel floating over the conversation.
 */
export function RunPane({
  agent,
  channelId,
  idle,
  elsewhere,
  onClose,
  settings,
  activeTab,
  onTabChange,
  defaultTab = "now",
}: {
  agent: Agent;
  channelId: string;
  idle: ReactNode;
  /** While a run is shown here: the agent's other work, given the run's id to leave out. */
  elsewhere?: (runId: string) => ReactNode;
  /** Hides the pane, from inside it (the owner, 24 November 2026: closing belongs to the pane that opened). */
  onClose?: () => void;
  /** The agent's page under Ajustes. Without it there is no such tab. */
  settings?: ReactNode;
  /** The tab shown, when the pane's owner holds it (Ajustes follows the conversation's address, `?agent=`). */
  activeTab?: Tab;
  /** A tab picked here. Without `activeTab` the pane changes tabs by itself too. */
  onTabChange?: (tab: Tab) => void;
  defaultTab?: Tab;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const [own, setOwn] = useState<Tab>(defaultTab);
  const chosen = activeTab ?? own;
  const setTab = (next: Tab) => {
    setOwn(next);
    onTabChange?.(next);
  };
  const mail = useMailTab(agent);
  const tab = (chosen === "mail" && !mail.shown) || (chosen === "settings" && !settings) ? "now" : chosen;
  const run = useStreams((s) =>
    [...runsAtWork(s, channelId), ...approvalWaitsIn(s, channelId)].find(
      (r) => r.agentId === agent.id && !r.provisional,
    ),
  );
  const pane = useRef<HTMLDivElement>(null);
  useMotionCue(pane, tab, "tab");
  const approvals = useApprovals(org.id);
  const { canStop, stop } = useStopRun();
  const simple = simpleScreens(org);
  const items = run ? toolItemsLive(run.work ?? [], false, false) : [];
  const calls = new Map((run?.work ?? []).flatMap((w) => (w.kind === "call" ? [[w.id, w] as const] : [])));
  const since = run?.startedAt ? Math.max(0, Math.round((Date.now() - run.startedAt) / 60_000)) : null;
  // What it works on, as the mock heads the pane ("Relatório da semana"): its line's subject (the task's title the
  // server or the agent gave it), else the file this run is making (the right hand shows no line), else its name.
  const making = useRunFile(channelId, run?.startedAt ?? null);
  const subject = useAgentPresence(agent.id)?.line?.subject?.trim() || making?.title.trim();
  const title = subject ? subject.charAt(0).toLocaleUpperCase(i18n.language) + subject.slice(1) : shownName(agent.name);
  return (
    <div ref={pane} className="vd-runpane vd-runpane--execution">
      <div className="vd-runpane__tabs">
        <Segmented
          size="sm"
          block
          label={t("places.run.tabs")}
          value={tab}
          onValueChange={(v) => setTab(v as Tab)}
          options={[
            { value: "now", label: t("places.run.now") },
            { value: "screen", label: t("places.run.screen") },
            { value: "files", label: t("places.run.files") },
            ...(mail.shown ? [{ value: "mail" as const, label: t("agentPage.ficha.mail"), count: mail.unread }] : []),
            ...(settings ? [{ value: "settings" as const, label: t("agentFront.settings") }] : []),
          ]}
        />
        {onClose && (
          <Button
            size="sm"
            variant="ghost"
            iconOnly
            icon="close"
            className="vd-runpane__close"
            aria-label={t("agentSide.hide")}
            title={t("agentSide.hide")}
            onClick={onClose}
          />
        )}
      </div>
      {tab === "now" &&
        (run ? (
          <>
            <div className="vd-runpane__head">
              <AgentAvatar agentId={agent.id} name={agent.name} size="sm" />
              <div>
                <b>{title}</b>
                <small>
                  {run.status === "waiting_approval"
                    ? t("places.run.callState.waiting")
                    : since === null
                      ? t("places.run.working")
                      : t("places.run.since", { count: since })}
                </small>
              </div>
            </div>
            <ol className="vd-timeline">
              {items.map((item) => {
                if (item.kind !== "call") return null;
                // The agent's own words for the step when they are a person's ("Li os posts da semana"), else the
                // step in doug-0046's lay phrase. Under it, what it came to once it ended: its counts in the reader's
                // words ("18 posts em 3 clientes", the engine's `stepOutcome`), else what it delivered (`stepResult`),
                // else the app it works in.
                const call = calls.get(item.key);
                const approval = approvalForCall(approvals.data, run.runId, call);
                const decision = approval ? asOfNow(approval).status : undefined;
                const signal =
                  decision === "pending"
                    ? "waiting"
                    : decision && decision !== "approved"
                      ? "refused"
                      : call?.unconfirmed
                        ? "unconfirmed"
                        : call?.refusal
                          ? "refused"
                          : call?.held && !decision
                            ? "waiting"
                            : item.line.state;
                const state =
                  signal === "waiting" || signal === "unconfirmed" || signal === "refused" ? "stop" : signal;
                // An approval gives permission. The call itself may still fail or lack a receipt.
                const label =
                  decision && decision !== "pending" && (decision !== "approved" || signal === "done")
                    ? t(`approvals.status.${decision}`)
                    : t(`places.run.callState.${signal}`);
                const duration = item.line.ms === null ? null : formatDuration(t, item.line.ms);
                const own = layWords(call?.detail);
                const where =
                  (call?.outcome ? outcomeWords(t, call.outcome) : null) ??
                  call?.result ??
                  (own ? (call?.service ?? null) : null);
                return (
                  <li key={item.key} className="vd-timeline__step" data-state={state} data-signal={signal}>
                    <StepMark signal={signal} />
                    <span className="vd-timeline__text">
                      <span>{own ?? toolPhrase(t, item.line, i18n.language, simple)}</span>
                      {where && <small>{where}</small>}
                      <small>
                        <span role="status">{label}</span>
                        {duration ? ` · ${duration}` : null}
                      </small>
                      {approval ? (
                        <DetailsLink item={{ kind: "approval", id: approval.id }} className="ac-link ac-link--action">
                          {t(decision === "pending" ? "common.reviewRequest" : "approval.seeRequest")}
                          {decision === "pending" && <Icon name="arrowRight" size={14} />}
                        </DetailsLink>
                      ) : null}
                    </span>
                  </li>
                );
              })}
              {/* Its plan's steps still to come (a computer brain's own words, `agent.plan`), after the calls: an
                  empty dot, quiet words, as the mock's "Te mostrar antes de enviar". */}
              {planNext(run.plan).map((s, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: the plan comes whole each time; a step is its place
                <li key={`plan-${i}`} className="vd-timeline__step" data-state="next">
                  <span className="vd-timeline__dot" aria-hidden="true" />
                  <span className="vd-timeline__text">
                    <span>{s.text}</span>
                  </span>
                </li>
              ))}
              {items.length === 0 && !run.plan?.length && (
                <li className="vd-timeline__step" data-state="run">
                  <span className="vd-timeline__dot" aria-hidden="true" />
                  <span>{t("places.run.thinking")}</span>
                </li>
              )}
            </ol>
            <RunScreen channelId={channelId} since={run.startedAt ?? null} />
            {elsewhere?.(run.runId)}
            <div className="vd-runpane__acts">
              {canStop(run) && (
                <Button onClick={() => stop(run)} className="vd-runpane__btn">
                  {t("places.run.stop")}
                </Button>
              )}
              {run.status !== "waiting_approval" && (
                <Button
                  className="vd-runpane__btn"
                  onClick={() => document.querySelector<HTMLTextAreaElement>(".ac-composer textarea")?.focus()}
                >
                  {t("places.run.idea")}
                </Button>
              )}
            </div>
          </>
        ) : (
          idle
        ))}
      {tab === "screen" && (
        <Suspense fallback={null}>
          <LazyAgentScreenLive agent={agent} />
        </Suspense>
      )}
      {tab === "files" && <RunFiles channelId={channelId} />}
      {tab === "mail" && (
        <Suspense fallback={null}>
          <LazyAgentMailPane agent={agent} />
        </Suspense>
      )}
      {tab === "settings" && <div className="vd-runpane__settings">{settings}</div>}
    </div>
  );
}

/** The file this conversation's run is making or touched since it started (a minute's slack), newest first. */
function useRunFile(channelId: string, since: number | null) {
  const { org } = useOrg();
  const files = useArtifacts(org.id, { channelId }).artifacts ?? [];
  return [...files]
    .filter((f) => since === null || Date.parse(f.updatedAt) >= since - 60_000)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
}

/**
 * A finished call's counts in the reader's words (`places.run.outcome.<code>`): "3 cartões movidos", "18 posts em 3
 * clientes", "Tarefa #12 criada". A code this build doesn't know says nothing (the line falls back).
 */
export function outcomeWords(t: TFunction, outcome: StepOutcome): string | null {
  const key =
    outcome.code === "posts_read" && outcome.of !== undefined
      ? outcome.of === 1
        ? "posts_in_client"
        : "posts_in_clients"
      : outcome.code;
  const say = t as unknown as (key: string, values: Record<string, unknown>) => string;
  return (
    say(`places.run.outcome.${key}`, { count: outcome.count, of: outcome.of, n: outcome.n, defaultValue: "" }) || null
  );
}

/**
 * What the agent has on its screen as it works, under its steps (the mock's small window): the file this conversation
 * is making, newest first. A spreadsheet is its table, the cells it filled only, in the reader's numbers (the mock's
 * "Cliente · Posts · Alcance"); another live file its cover; anything else its card. A quiet skeleton until it loads.
 * Nothing when the run made or touched no file yet.
 */
function RunScreen({ channelId, since }: { channelId: string; since: number | null }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const latest = useRunFile(channelId, since);
  const file = useArtifact(org.id, latest?.id ?? null).data;
  if (!latest) return null;
  const content = file?.content;
  return (
    <section className="vd-runscreen" aria-label={`${t("places.run.screen")}: ${latest.title}`}>
      <span className="vd-runscreen__bar" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      {!file ? (
        <span className="vd-runscreen__wait" aria-hidden="true" />
      ) : content?.kind === "spreadsheet" ? (
        <ScreenSheet preview={content.preview} />
      ) : content && (content.kind === "document" || content.kind === "slides" || content.kind === "canvas") ? (
        <div className="vd-runscreen__cover">
          <Suspense fallback={null}>
            <LazyLiveCover content={content} fileId={latest.id} size="md" here={false} />
          </Suspense>
        </div>
      ) : (
        <ArtifactCard artifact={{ id: latest.id, title: latest.title }} />
      )}
    </section>
  );
}

/** A spreadsheet as the agent's window shows it: the rows and columns that hold something, the first row as its head. */
function ScreenSheet({ preview }: { preview: SheetPreview }) {
  const { i18n } = useTranslation();
  const locale = sheetLocale(i18n.language);
  const rows = preview.rows.filter((r) => r.some((c) => c?.trim()));
  const cols = Math.max(0, ...rows.map((r) => r.reduce((n, c, i) => (c?.trim() ? i + 1 : n), 0)));
  if (rows.length === 0 || cols === 0) return <span className="vd-runscreen__wait" aria-hidden="true" />;
  const [head, ...body] = rows;
  const cell = (text: string | undefined) => (text ? relocalize(text, locale) : "");
  const numeric = (text: string | undefined) => Boolean(text && /^[-+(]?[\d.,]+%?\)?$/.test(text.trim()));
  return (
    <table className="vd-runscreen__sheet">
      <thead>
        <tr>
          {Array.from({ length: cols }, (_, c) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of columns.
            <th key={c}>{cell(head?.[c])}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {body.map((r, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the preview's rows have no ids.
          <tr key={i}>
            {Array.from({ length: cols }, (_, c) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a fixed row of cells.
              <td key={c} data-num={numeric(r[c]) || undefined}>
                {cell(r[c])}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function RunFiles({ channelId }: { channelId: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const files = useArtifacts(org.id, { channelId }).artifacts ?? [];
  if (files.length === 0) return <p className="vd-muted">{t("places.run.noFiles")}</p>;
  return (
    // Each file as the chat shows it: its picture (an image, a video's frame, a page) on top, its name and when under
    // it, two to a row; a click opens it (the owner, 24 November 2026: files you can see, as the Drive's grid).
    <ul className="vd-runfiles">
      {files.slice(0, 40).map((f) => (
        <li key={f.id}>
          <ArtifactCard artifact={{ id: f.id, title: f.title }} />
        </li>
      ))}
    </ul>
  );
}

const marks = {
  waiting: "waiting",
  refused: "alert",
  unconfirmed: "info",
  fail: "alert",
  stop: "info",
  done: "check",
  run: null,
} satisfies Record<string, IconName | null>;
function StepMark({ signal }: { signal: keyof typeof marks }) {
  const ref = useRef<HTMLSpanElement>(null);
  useMotionCue(ref, signal);
  const icon = marks[signal];
  return (
    <span ref={ref} className="vd-timeline__dot" aria-hidden="true">
      {icon && <Icon name={icon} size={signal === "done" ? 14 : 18} />}
    </span>
  );
}
