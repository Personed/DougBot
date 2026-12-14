import type { RunUsage } from "@talos/client";
import { useApi, useRunsUsage, useRunUsage } from "@talos/client";
import { clockAt, formatInt, formatTokensShort, formatUsd } from "@talos/client/lib/format";
import {
  groupRuns,
  RUN_USAGE_GROUPS,
  RUN_USAGE_PERIODS,
  type RunUsageGroup,
  type RunUsageLine,
  type RunUsagePeriod,
  type RunUsageTotals,
  runsTotals,
  runUsageRange,
} from "@talos/client/lib/run-usage";
import { Button, Card, Dialog, DialogBody, EmptyState, Icon, InfoHint, Segmented, Select, Toolbar } from "@talos/ui";
import type { TFunction } from "i18next";
import { Fragment, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { fileSaver } from "@/components/artifacts/fileSaver";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import "./people-usage.css";

/*
 * Usage by run (ADR 0063 addendum 2026-12-11): Configurações › Uso › Por execução. Every agent run of a period with
 * its tokens by kind (new input, output, read from the cache, written to the cache), grouped by run, task or agent,
 * a CSV of the same lines, and a run's steps in a dialog. Runs in a conversation the reader doesn't see keep only
 * their agent, time and numbers.
 */

function placeName(t: TFunction, run: RunUsage) {
  if (run.hidden || !run.place) return t("runUsage.place.hidden");
  if (run.place.kind === "dm") return t("runUsage.place.dm");
  return run.place.name ? `#${run.place.name}` : t("runUsage.place.hidden");
}

function runContextLabel(t: TFunction, run: RunUsage) {
  if (run.handoff) return t("runUsage.handoffFrom", { agent: run.handoff.fromAgentName });
  return placeName(t, run);
}

function lineTitle(t: TFunction, line: RunUsageLine, group: RunUsageGroup) {
  const run = line.latest;
  if (group === "agent") return run.agentName;
  if (group === "task") return run.task ? `#${run.task.number} ${run.task.title}` : t("runUsage.place.noTask");
  return run.task ? `#${run.task.number} ${run.task.title}` : runContextLabel(t, run);
}

function Amount({ totals }: { totals: RunUsageTotals }) {
  const { i18n } = useTranslation();
  if (totals.costUsd === null) return <span className="muted">—</span>;
  return (
    <>
      {totals.estimated ? "≈ " : ""}
      {formatUsd(i18n.language, totals.costUsd)}
    </>
  );
}

export function RunUsageTab() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const dir = useDirectory(org.id);
  const [period, setPeriod] = useState<RunUsagePeriod>("today");
  const [agentId, setAgentId] = useState("all");
  const [group, setGroup] = useState<RunUsageGroup>("run");
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [open, setOpen] = useState<string | null>(null);
  const toggleTask = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  // The period's bounds are taken once per choice: a new "now" on every render would be a new query each time.
  const range = useMemo(() => runUsageRange(period), [period]);
  const query = agentId === "all" ? range : { ...range, agentId };
  const usage = useRunsUsage(org.id, query);
  const lines = useMemo(() => (usage.data ? groupRuns(usage.data.runs, group) : []), [usage.data, group]);
  if (!api.orgs.usageRuns) return null;
  const data = usage.data;
  const totals = data ? runsTotals(data.runs) : null;
  const money = data?.money ?? false;
  const short = (n: number) => formatTokensShort(t, i18n.language, n);
  const csv = api.orgs.usageRunsCsvUrl;
  return (
    <>
      <div className="pu-head">
        <div className="pu-head__text">
          <h3 className="pu-title ac-hintline">
            <span>{t("runUsage.title")}</span>
            <InfoHint name={t("common.about", { label: t("runUsage.title") })}>{t("runUsage.about")}</InfoHint>
          </h3>
          {totals && (
            <span className="muted">
              {t("runUsage.sub", { runs: formatInt(i18n.language, totals.runs), tokens: short(totals.total) })}
            </span>
          )}
        </div>
        {csv && (
          <span className="pu-head__acts">
            <Button
              size="sm"
              icon="download"
              onClick={() =>
                fileSaver.save(
                  csv(org.id, query),
                  `usage-by-run-${range.from.slice(0, 10)}-${range.to.slice(0, 10)}.csv`,
                )
              }
            >
              {t("runUsage.export")}
            </Button>
          </span>
        )}
      </div>
      <Toolbar size="sm">
        <Select
          size="sm"
          aria-label={t("runUsage.periodLabel")}
          value={period}
          onValueChange={setPeriod}
          options={RUN_USAGE_PERIODS.map((p) => ({ value: p, label: t(`runUsage.period.${p}`) }))}
        />
        <Select
          size="sm"
          aria-label={t("runUsage.agentLabel")}
          value={agentId}
          onValueChange={setAgentId}
          options={[
            { value: "all", label: t("runUsage.agentAll") },
            ...dir.agents.map((a) => ({ value: a.id, label: a.name })),
          ]}
        />
        <Segmented
          size="sm"
          label={t("runUsage.groupLabel")}
          value={group}
          onValueChange={setGroup}
          options={RUN_USAGE_GROUPS.map((g) => ({ value: g, label: t(`runUsage.group.${g}`) }))}
        />
      </Toolbar>
      {usage.isLoading ? (
        <LoadingList count={6} avatar trailing />
      ) : !data ? (
        <ErrorState error={usage.error} onRetry={() => void usage.refetch()} />
      ) : lines.length === 0 ? (
        <EmptyState size="panel" title={t("runUsage.emptyTitle")}>
          {t("runUsage.empty")}
        </EmptyState>
      ) : (
        <>
          {data.truncated && (
            <p className="pu-hint">
              <Icon name="info" size={16} />
              <span>{t("runUsage.truncated", { n: formatInt(i18n.language, data.runs.length) })}</span>
            </p>
          )}
          <Card className="pu-table-card">
            <table className="pu-table ru-table">
              <thead>
                <tr>
                  <th>{t(`runUsage.group.${group}`)}</th>
                  {group !== "run" && <th className="pu-num">{t("runUsage.columns.runs")}</th>}
                  <th className="pu-num">{t("runUsage.columns.input")}</th>
                  <th className="pu-num">{t("runUsage.columns.output")}</th>
                  <th className="pu-num">{t("runUsage.columns.cacheRead")}</th>
                  <th className="pu-num">{t("runUsage.columns.cacheWrite")}</th>
                  <th className="pu-num">{t("runUsage.columns.total")}</th>
                  {money && <th className="pu-num">{t("runUsage.columns.cost")}</th>}
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => {
                  const run = line.run;
                  const openRun = run && !run.hidden ? () => setOpen(run.runId) : undefined;
                  const expandable = group === "task" && line.runs.length > 0;
                  const isExpanded = expandable && expanded.has(line.key);
                  const rowAction = openRun ?? (expandable ? () => toggleTask(line.key) : undefined);
                  const who =
                    line.agentIds.length > 1
                      ? t("runUsage.agents", { n: line.agentIds.length })
                      : line.latest.agentName;
                  const taskSub =
                    line.handoffCount > 0 ? `${who} · ${t("runUsage.handoffs", { count: line.handoffCount })}` : who;
                  const text = run ? (
                    <>
                      <span className="ru-when tabular">{clockAt(i18n.language, run.createdAt)}</span>
                      <span className="ru-sub">{`${run.agentName} · ${lineTitle(t, line, group)}`}</span>
                    </>
                  ) : group === "agent" ? (
                    <span className="ru-agent">
                      <span className="ru-agent__face">
                        <AgentAvatar agentId={line.latest.agentId} name={line.latest.agentName} size="xs" />
                      </span>
                      <span className="ru-when">{line.latest.agentName}</span>
                    </span>
                  ) : (
                    <>
                      <span className="ru-task-head">
                        <Icon
                          name={isExpanded ? "chevronDown" : "chevronRight"}
                          size={14}
                          className="ru-task-chevron"
                        />
                        <span className="ru-when">{lineTitle(t, line, group)}</span>
                      </span>
                      <span className="ru-sub ru-task-sub">{taskSub}</span>
                    </>
                  );
                  return (
                    <Fragment key={line.key}>
                      <tr className={rowAction ? "pu-row" : undefined} onClick={rowAction}>
                        <td className="ru-what">
                          {rowAction ? (
                            <button
                              type="button"
                              className="ru-open"
                              aria-expanded={expandable ? isExpanded : undefined}
                              onClick={(e) => {
                                e.stopPropagation();
                                rowAction();
                              }}
                            >
                              {text}
                            </button>
                          ) : (
                            <span className="ru-open">{text}</span>
                          )}
                        </td>
                        {group !== "run" && (
                          <td className="pu-num tabular">{formatInt(i18n.language, line.totals.runs)}</td>
                        )}
                        <td className="pu-num tabular">{short(line.totals.input)}</td>
                        <td className="pu-num tabular">{short(line.totals.output)}</td>
                        <td className="pu-num tabular">{short(line.totals.cacheRead)}</td>
                        <td className="pu-num tabular">{short(line.totals.cacheWrite)}</td>
                        <td className="pu-num tabular ru-total">{short(line.totals.total)}</td>
                        {money && (
                          <td className="pu-num tabular">
                            <Amount totals={line.totals} />
                          </td>
                        )}
                      </tr>
                      {isExpanded &&
                        line.runs.map((child) => {
                          const childTotals = runsTotals([child]);
                          const openChild = !child.hidden ? () => setOpen(child.runId) : undefined;
                          const childLabel = (
                            <span className="ru-agent">
                              <span className="ru-agent__face">
                                <AgentAvatar agentId={child.agentId} name={child.agentName} size="xs" />
                              </span>
                              <span className="ru-child__body">
                                <span className="ru-child__head">
                                  <span className="ru-when">{child.agentName}</span>
                                  <span className="ru-child__time tabular">
                                    {clockAt(i18n.language, child.createdAt)}
                                  </span>
                                </span>
                                <span className="ru-sub">{runContextLabel(t, child)}</span>
                              </span>
                            </span>
                          );
                          return (
                            <tr
                              key={`${line.key}:${child.runId}`}
                              className={openChild ? "pu-row ru-child" : "ru-child"}
                              onClick={openChild}
                            >
                              <td className="ru-what ru-child__what">
                                {openChild ? (
                                  <button
                                    type="button"
                                    className="ru-open"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openChild();
                                    }}
                                  >
                                    {childLabel}
                                  </button>
                                ) : (
                                  <span className="ru-open">{childLabel}</span>
                                )}
                              </td>
                              <td className="pu-num tabular muted" aria-hidden="true" />
                              <td className="pu-num tabular">{short(childTotals.input)}</td>
                              <td className="pu-num tabular">{short(childTotals.output)}</td>
                              <td className="pu-num tabular">{short(childTotals.cacheRead)}</td>
                              <td className="pu-num tabular">{short(childTotals.cacheWrite)}</td>
                              <td className="pu-num tabular">{short(childTotals.total)}</td>
                              {money && (
                                <td className="pu-num tabular">
                                  <Amount totals={childTotals} />
                                </td>
                              )}
                            </tr>
                          );
                        })}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </Card>
        </>
      )}
      <RunSteps runId={open} money={money} onClose={() => setOpen(null)} />
    </>
  );
}

/** One run's steps: each model call's tokens, then each tool it called. */
function RunSteps({ runId, money, onClose }: { runId: string | null; money: boolean; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const detail = useRunUsage(org.id, runId);
  const data = detail.data;
  const short = (n: number) => formatTokensShort(t, i18n.language, n);
  const run = data?.run;
  const totals = run ? runsTotals([run]) : null;
  return (
    <Dialog
      open={runId !== null}
      onOpenChange={(o) => !o && onClose()}
      title={run ? run.agentName : t("runUsage.steps.title")}
      closeLabel={t("common.close")}
      width={560}
      leading={run ? <AgentAvatar agentId={run.agentId} name={run.agentName} size="md" /> : null}
      subtitle={run ? `${clockAt(i18n.language, run.createdAt)} · ${runContextLabel(t, run)}` : undefined}
    >
      <DialogBody>
        {!data || !totals ? (
          detail.isError ? (
            <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
          ) : (
            <LoadingList count={4} trailing />
          )
        ) : (
          <div className="ru-steps">
            <p className="ru-steps__sum">
              <span>{`${t("runUsage.columns.input")} ${short(totals.input)}`}</span>
              <span>{`${t("runUsage.columns.output")} ${short(totals.output)}`}</span>
              <span>{`${t("runUsage.columns.cacheRead")} ${short(totals.cacheRead)}`}</span>
              <span>{`${t("runUsage.columns.cacheWrite")} ${short(totals.cacheWrite)}`}</span>
              {money && totals.costUsd !== null && (
                <span>
                  <Amount totals={totals} />
                </span>
              )}
            </p>
            <section>
              <h4 className="pu-h4">{t("runUsage.steps.calls", { n: data.calls.length })}</h4>
              {data.calls.length === 0 ? (
                <p className="muted">{t("runUsage.steps.noCalls")}</p>
              ) : (
                <div className="ru-scroll">
                  <table className="pu-table ru-mini">
                    <thead>
                      <tr>
                        <th>{t("runUsage.columns.when")}</th>
                        <th className="pu-num">{t("runUsage.columns.input")}</th>
                        <th className="pu-num">{t("runUsage.columns.output")}</th>
                        <th className="pu-num">{t("runUsage.columns.cacheRead")}</th>
                        <th className="pu-num">{t("runUsage.columns.cacheWrite")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.calls.map((c) => (
                        <tr key={`${c.at}-${c.turn ?? ""}-${c.model ?? ""}-${c.inputTokens}-${c.outputTokens}`}>
                          <td className="tabular">{clockAt(i18n.language, c.at)}</td>
                          <td className="pu-num tabular">{short(c.inputTokens)}</td>
                          <td className="pu-num tabular">{short(c.outputTokens)}</td>
                          <td className="pu-num tabular">{short(c.cacheReadTokens)}</td>
                          <td className="pu-num tabular">{short(c.cacheWriteTokens)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
            <section>
              <h4 className="pu-h4">{t("runUsage.steps.tools", { n: data.tools.length })}</h4>
              {data.tools.length === 0 ? (
                <p className="muted">{t("runUsage.steps.noTools")}</p>
              ) : (
                <div className="ru-scroll">
                  <table className="pu-table ru-mini">
                    <thead>
                      <tr>
                        <th>{t("runUsage.steps.tool")}</th>
                        <th className="pu-num">{t("runUsage.steps.toolCalls")}</th>
                        <th className="pu-num">{t("runUsage.steps.images")}</th>
                        <th className="pu-num">{t("runUsage.steps.resultChars")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.tools.map((tool) => (
                        <tr key={tool.name}>
                          <td>
                            <code className="ac-inlinecode">{tool.name}</code>
                            {tool.errors > 0 && (
                              <span className="ru-errors">{t("runUsage.steps.errors", { n: tool.errors })}</span>
                            )}
                          </td>
                          <td className="pu-num tabular">{formatInt(i18n.language, tool.calls)}</td>
                          <td className="pu-num tabular">{formatInt(i18n.language, tool.images)}</td>
                          <td className="pu-num tabular">{short(tool.resultChars)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>
        )}
      </DialogBody>
    </Dialog>
  );
}
