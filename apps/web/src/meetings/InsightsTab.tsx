import type { MeetingHistoryAnswer, MeetingHistoryCitation, MeetingInsightRange } from "@talos/client";
import { useApi } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Card, CardHeader, ChipButton, EmptyState, Input, Segmented, Skeleton } from "@talos/ui";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, Fragment, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { dateTime, type MeetingFocus, msStamp } from "./hub-format";

const RANGES: { value: MeetingInsightRange; days: number }[] = [
  { value: "7d", days: 7 },
  { value: "30d", days: 30 },
  { value: "90d", days: 90 },
];

/**
 * Insights (docs/adr/doug-0127-meetings-hub.md, phase 3): a question answered from the meetings the person reads,
 * with citations that open the transcript at the line, and the period's digest: counts, recurring topics, recent
 * decisions, next steps still open (each sent to Projects in one click) and who spoke most.
 */
export function InsightsTab({ onOpen }: { onOpen: (focus: MeetingFocus) => void }) {
  const api = useApi();
  const [range, setRange] = useState<MeetingInsightRange>("30d");
  if (!api.meetings?.insights || !api.meetings.ask) return null;
  return (
    <div className="mh-insights">
      <AskCard onOpen={onOpen} />
      <Digest range={range} onRange={setRange} onOpen={onOpen} />
    </div>
  );
}

function AskCard({ onOpen }: { onOpen: (focus: MeetingFocus) => void }) {
  const { t } = useTranslation();
  const api = useApi();
  const { org } = useOrg();
  const [question, setQuestion] = useState("");
  const [range, setRange] = useState<MeetingInsightRange>("90d");
  const ask = useMutation({
    mutationFn: (q: string) =>
      api.meetings!.ask!(org.id, { question: q, days: RANGES.find((r) => r.value === range)?.days }),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = question.trim();
    if (q) ask.mutate(q);
  };
  const open = (c: MeetingHistoryCitation) =>
    onOpen({ sessionId: c.sessionId, seq: c.seq, excerpt: c.excerpt, speakerName: c.speakerName });

  return (
    <Card>
      <CardHeader icon="sparkle" title={t("meetings.hub.insights.askTitle")} />
      <div className="mh-card__body">
        <form className="mh-ask" onSubmit={submit}>
          <Input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={500}
            placeholder={t("meetings.hub.insights.askPlaceholder")}
            aria-label={t("meetings.hub.insights.askLabel")}
          />
          <div className="mh-ask__acts">
            <Segmented
              size="sm"
              label={t("meetings.hub.insights.askRange")}
              value={range}
              onValueChange={setRange}
              options={RANGES.map((r) => ({ value: r.value, label: t("meetings.hub.insights.days", { n: r.days }) }))}
            />
            <Button type="submit" variant="primary" loading={ask.isPending} disabled={!question.trim()}>
              {t("meetings.hub.insights.ask")}
            </Button>
          </div>
        </form>
        {ask.isError && (
          <p className="mh-error" role="alert">
            {errorText(t, ask.error)}
          </p>
        )}
        {ask.data && <Answer answer={ask.data} onCite={open} />}
      </div>
    </Card>
  );
}

/** The answer with each `[#n]` it cites made a button, then every citation as a pill under it. */
function Answer({ answer, onCite }: { answer: MeetingHistoryAnswer; onCite: (c: MeetingHistoryCitation) => void }) {
  const { t, i18n } = useTranslation();
  const byIndex = new Map(answer.citations.map((c) => [c.index, c]));
  const parts: ReactNode[] = [];
  let last = 0;
  for (const m of answer.answer.matchAll(/\[#(\d+)\]/g)) {
    const cite = byIndex.get(Number(m[1]));
    if (!cite || m.index === undefined) continue;
    parts.push(answer.answer.slice(last, m.index));
    parts.push(
      <button
        key={`c-${m.index}`}
        type="button"
        className="mh-cite"
        onClick={() => onCite(cite)}
        aria-label={t("meetings.hub.insights.openExcerpt", { n: cite.index, title: cite.sessionTitle })}
      >
        {cite.index}
      </button>,
    );
    last = m.index + m[0].length;
  }
  parts.push(answer.answer.slice(last));

  return (
    <div className="mh-answer" aria-live="polite">
      <p className="mh-answer__text">
        {parts.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one answer never move.
          <Fragment key={i}>{p}</Fragment>
        ))}
      </p>
      {answer.mode === "extractive" && (
        <p className="mh-muted mh-answer__note">{t("meetings.hub.insights.extractive")}</p>
      )}
      {answer.citations.length > 0 && (
        <ul className="mh-cites" aria-label={t("meetings.hub.insights.sources")}>
          {answer.citations.map((c) => (
            <li key={c.index}>
              <ChipButton onClick={() => onCite(c)}>
                [{c.index}] {c.sessionTitle} · {msStamp(c.startMs)} · {c.speakerName}
                {c.endedAt ? ` · ${dateTime(c.endedAt, i18n.language)}` : ""}
              </ChipButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Digest({
  range,
  onRange,
  onOpen,
}: {
  range: MeetingInsightRange;
  onRange: (r: MeetingInsightRange) => void;
  onOpen: (focus: MeetingFocus) => void;
}) {
  const { t, i18n } = useTranslation();
  const api = useApi();
  const { org } = useOrg();
  const qc = useQueryClient();
  const toast = useToast();
  const query = useQuery({
    queryKey: ["meetings", org.id, "insights", range],
    queryFn: () => api.meetings!.insights!(org.id, { range }),
    placeholderData: keepPreviousData,
  });
  const send = useMutation({
    mutationFn: (item: { sessionId: string; itemId: string }) =>
      api.meetings!.sendToProject!(org.id, item.sessionId, item.itemId),
    onSuccess: (res) => {
      if (res.created) toast.show(t("meetings.hub.taskCreated", { number: res.issueNumber }));
      qc.invalidateQueries({ queryKey: ["meetings", org.id, "insights"] });
      qc.invalidateQueries({ queryKey: ["meetings", org.id, "session", res.session.id] });
    },
    onError: (e) => toast.show(errorText(t, e)),
  });

  const data = query.data;
  const totals = data?.totals;
  return (
    <section className="mh-digest" aria-label={t("meetings.hub.insights.digest")}>
      <div className="mh-digest__bar">
        <h2 className="mh-digest__title">{t("meetings.hub.insights.digest")}</h2>
        <Segmented
          size="sm"
          label={t("meetings.hub.insights.period")}
          value={range}
          onValueChange={onRange}
          options={RANGES.map((r) => ({ value: r.value, label: t("meetings.hub.insights.days", { n: r.days }) }))}
        />
      </div>
      {query.isPending ? (
        <Skeleton height={160} />
      ) : query.isError ? (
        <EmptyState
          size="panel"
          title={t("meetings.hub.loadFailed")}
          actions={<Button onClick={() => query.refetch()}>{t("common.retry")}</Button>}
        >
          {errorText(t, query.error)}
        </EmptyState>
      ) : !data || !totals || totals.sessionsCount === 0 ? (
        <EmptyState size="panel" agent title={t("meetings.hub.insights.emptyTitle")}>
          {t("meetings.hub.insights.emptyBody")}
        </EmptyState>
      ) : (
        <>
          <dl className="mh-stats">
            <Stat label={t("meetings.hub.insights.recorded")} value={totals.sessionsCount} />
            <Stat label={t("meetings.hub.insights.hours")} value={hours(totals.totalMinutes, i18n.language)} />
            <Stat label={t("meetings.hub.insights.decisions")} value={totals.decisionsCount} />
            <Stat label={t("meetings.hub.insights.openItems")} value={totals.openActionItemsCount} />
            <Stat label="Meet · Teams" value={`${totals.meetCount} · ${totals.teamsCount}`} />
          </dl>

          {data.topTopics.length > 0 && (
            <Card>
              <CardHeader icon="sparkle" title={t("meetings.hub.insights.topics")} />
              <ul className="mh-card__body mh-topics">
                {data.topTopics.map((x) => (
                  <li key={x.topic} className="mh-topic">
                    <span>{x.topic}</span>
                    <span className="mh-topic__count">{x.count}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <div className="mh-digest__cols">
            <Card>
              <CardHeader icon="check" title={t("meetings.hub.insights.recentDecisions")} />
              <div className="mh-card__body">
                {data.recentDecisions.length === 0 ? (
                  <p className="mh-muted">{t("meetings.hub.insights.noDecisions")}</p>
                ) : (
                  <ul className="mh-rows">
                    {data.recentDecisions.map((d) => (
                      <li key={`${d.sessionId}-${d.id}`}>
                        <button
                          type="button"
                          className="mh-row"
                          onClick={() =>
                            onOpen({ sessionId: d.sessionId, seq: d.quoteSeq, excerpt: d.text, speakerName: null })
                          }
                        >
                          <span className="mh-row__title">{d.text}</span>
                          <span className="mh-meeting__meta">
                            <span>{d.sessionTitle}</span>
                            {d.endedAt && <span>{dateTime(d.endedAt, i18n.language)}</span>}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </Card>

            <Card>
              <CardHeader icon="waiting" title={t("meetings.hub.insights.openItems")} />
              <div className="mh-card__body">
                {data.openActionItems.length === 0 ? (
                  <p className="mh-muted">{t("meetings.hub.insights.allDone")}</p>
                ) : (
                  <ul className="mh-steps">
                    {data.openActionItems.map((a) => {
                      const key = `${a.sessionId}:${a.itemId}`;
                      const sending =
                        send.isPending && `${send.variables?.sessionId}:${send.variables?.itemId}` === key;
                      return (
                        <li key={key} className="mh-step">
                          <button
                            type="button"
                            className="mh-step__main mh-row"
                            onClick={() =>
                              onOpen({ sessionId: a.sessionId, seq: a.quoteSeq, excerpt: a.title, speakerName: null })
                            }
                          >
                            <span className="mh-step__title">{a.title}</span>
                            <span className="mh-meeting__meta">
                              <span>{a.sessionTitle}</span>
                              {a.ownerHint && <span>{a.ownerHint}</span>}
                              {a.dueHint && <span>{t("meetings.hub.due", { when: a.dueHint })}</span>}
                            </span>
                          </button>
                          <Button
                            size="sm"
                            variant="ghost"
                            loading={sending}
                            disabled={send.isPending && !sending}
                            onClick={() => send.mutate({ sessionId: a.sessionId, itemId: a.itemId })}
                          >
                            {t("meetings.hub.toProjects")}
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </Card>
          </div>

          {data.topSpeakers.length > 0 && (
            <Card>
              <CardHeader icon="members" title={t("meetings.hub.insights.speakers")} />
              <ul className="mh-card__body mh-talk">
                {data.topSpeakers.map((s) => (
                  <li key={s.speakerName} className="mh-talk__row">
                    <span className="mh-talk__who">{s.speakerName}</span>
                    <span className="mh-talk__bar" aria-hidden="true">
                      <span className="mh-talk__fill" style={{ width: `${Math.min(100, Math.max(0, s.sharePct))}%` }} />
                    </span>
                    <span className="mh-talk__pct">
                      {s.sharePct}% · {msStamp(s.durationMs)} ·{" "}
                      {t("meetings.hub.insights.meetings", { count: s.sessionsCount })}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="mh-stat">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function hours(minutes: number, locale: string): string {
  if (minutes < 60) return `${minutes} min`;
  const h = minutes / 60;
  const shown = new Intl.NumberFormat(locale, { maximumFractionDigits: h < 10 ? 1 : 0 }).format(h);
  return `${shown} h`;
}
