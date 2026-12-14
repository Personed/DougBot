import type { MeetingSessionItem, MeetingSummaryTemplateId } from "@talos/client";
import { useApi } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Segmented } from "@talos/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { FollowUpDialog } from "./FollowUpDialog";
import { msStamp, TEMPLATE_IDS, templateName } from "./hub-format";

/**
 * A meeting's structured minutes (docs/adr/doug-0127-meetings-hub.md, phase 2): the template, the overview, what the
 * template brings out, decisions, next steps (each sent to Tarefas in one click), who spoke how much, and a follow-up
 * draft to copy. The page holds no board: a step sent becomes a task in Tarefas, linked from here.
 */
export function SummaryPanel({ session }: { session: MeetingSessionItem }) {
  const { t } = useTranslation();
  const api = useApi();
  const { org } = useOrg();
  const qc = useQueryClient();
  const toast = useToast();
  const summary = session.summaryJson ?? null;
  const [template, setTemplate] = useState<MeetingSummaryTemplateId>(
    summary?.templateId ?? session.templateId ?? "executive",
  );
  const [followUp, setFollowUp] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = ["meetings", org.id, "session", session.id];
  const keep = (next: MeetingSessionItem) =>
    qc.setQueryData<MeetingSessionItem>(key, (cur) => ({ ...next, recentSegments: cur?.recentSegments }));

  const write = useMutation({
    mutationFn: () => api.meetings!.summarize!(org.id, session.id, template),
    onSuccess: (next) => {
      setError(null);
      keep(next);
    },
    onError: (e) => setError(errorText(t, e)),
  });
  const send = useMutation({
    mutationFn: (itemId: string) => api.meetings!.sendToProject!(org.id, session.id, itemId),
    onSuccess: (res) => {
      setError(null);
      keep(res.session);
      if (res.created) toast.show(t("meetings.hub.taskCreated", { number: res.issueNumber }));
    },
    onError: (e) => setError(errorText(t, e)),
  });

  if (!api.meetings?.summarize) return null;
  const stale = summary && summary.templateId !== template;

  return (
    <section className="mh-summary" aria-label={t("meetings.hub.summary.label")}>
      <div className="mh-summary__bar">
        <Segmented
          size="sm"
          label={t("meetings.hub.summary.template")}
          value={template}
          onValueChange={setTemplate}
          options={TEMPLATE_IDS.map((v) => ({ value: v, label: templateName(t, v) }))}
        />
        <div className="mh-summary__acts">
          <Button
            size="sm"
            variant={!summary || stale ? "primary" : "default"}
            icon={summary ? "refresh" : "sparkle"}
            loading={write.isPending}
            onClick={() => write.mutate()}
          >
            {summary ? t("meetings.hub.update") : t("meetings.hub.summary.generate")}
          </Button>
          {summary && (
            <Button size="sm" icon="send" onClick={() => setFollowUp(true)}>
              {t("meetings.hub.summary.followUp")}
            </Button>
          )}
        </div>
      </div>
      {error && (
        <p className="mh-error" role="alert">
          {error}
        </p>
      )}

      {!summary ? (
        <p className="mh-muted">{t("meetings.hub.summary.intro")}</p>
      ) : (
        <div className="mh-summary__body">
          <p className="mh-summary__overview">{summary.overview}</p>

          {summary.highlights.length > 0 && (
            <dl className="mh-summary__highlights">
              {summary.highlights.map((h) => (
                <div key={h.label} className="mh-summary__highlight">
                  <dt>{h.label}</dt>
                  <dd>{h.value}</dd>
                </div>
              ))}
            </dl>
          )}

          <div className="mh-summary__block">
            <h3 className="mh-summary__heading">{t("meetings.hub.summary.decisions")}</h3>
            {summary.decisions.length === 0 ? (
              <p className="mh-muted">{t("meetings.hub.summary.noDecisions")}</p>
            ) : (
              <ul className="mh-summary__list">
                {summary.decisions.map((d) => (
                  <li key={d.id}>
                    {d.text}
                    {d.quoteSeq != null && <span className="mh-summary__cite"> #{d.quoteSeq}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="mh-summary__block">
            <h3 className="mh-summary__heading">{t("meetings.hub.summary.nextSteps")}</h3>
            {summary.actionItems.length === 0 ? (
              <p className="mh-muted">{t("meetings.hub.summary.noSteps")}</p>
            ) : (
              <ul className="mh-steps">
                {summary.actionItems.map((a) => (
                  <li key={a.id} className="mh-step">
                    <div className="mh-step__main">
                      <span className="mh-step__title">{a.title}</span>
                      {(a.ownerHint || a.dueHint || a.quoteSeq != null) && (
                        <span className="mh-meeting__meta">
                          {a.ownerHint && <span>{a.ownerHint}</span>}
                          {a.dueHint && <span>{t("meetings.hub.due", { when: a.dueHint })}</span>}
                          {a.quoteSeq != null && <span>#{a.quoteSeq}</span>}
                        </span>
                      )}
                    </div>
                    {a.issueNumber != null ? (
                      <Link
                        to="/org/$orgId/issues/$number"
                        params={{ orgId: org.id, number: String(a.issueNumber) }}
                        className="mh-step__task"
                      >
                        #{a.issueNumber}
                      </Link>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={send.isPending && send.variables === a.id}
                        disabled={send.isPending && send.variables !== a.id}
                        onClick={() => send.mutate(a.id)}
                      >
                        {t("meetings.hub.toProjects")}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {summary.talkShare.length > 0 && (
            <div className="mh-summary__block">
              <h3 className="mh-summary__heading">{t("meetings.hub.summary.talkTime")}</h3>
              <ul className="mh-talk">
                {summary.talkShare.map((s) => (
                  <li key={s.speakerName} className="mh-talk__row">
                    <span className="mh-talk__who">{s.speakerName}</span>
                    <span className="mh-talk__bar" aria-hidden="true">
                      <span className="mh-talk__fill" style={{ width: `${Math.min(100, Math.max(0, s.sharePct))}%` }} />
                    </span>
                    <span className="mh-talk__pct">
                      {s.sharePct}% · {msStamp(s.durationMs)}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {followUp && <FollowUpDialog sessionId={session.id} onClose={() => setFollowUp(false)} />}
    </section>
  );
}
