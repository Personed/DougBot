import { type AuditRow, useApi, useAudit, useAuditIntegrity } from "@talos/client";
import { auditUnasked } from "@talos/client/lib/approvals-level";
import {
  AUDIT_HIDDEN,
  AUDIT_RANGES,
  AUDIT_SHOWS,
  type AuditDiffEntry,
  type AuditMark,
  type AuditRange,
  type AuditShow,
  auditActorName,
  auditAnnotationText,
  auditApprovalText,
  auditCut,
  auditDiffEntries,
  auditDlp,
  auditHiddenHosts,
  auditHint,
  auditHintFull,
  auditIntegrityText,
  auditOperationText,
  auditOutcome,
  auditPhrase,
  auditQueryOf,
  auditReason,
  auditReasonKey,
  auditRoutine,
  auditSecretText,
  auditSentence,
  auditStr,
  auditSubLine,
  auditSystemReason,
  auditToolSaid,
  auditValueText,
  auditWhere,
  TOOL_CALL,
} from "@talos/client/lib/audit";
import { humanize } from "@talos/client/lib/custom-tools";
import { dayLabel, formatTime, whenAt } from "@talos/client/lib/format";
import {
  Button,
  Chip,
  type ChipProps,
  EmptyState,
  GroupHeading,
  Icon,
  Menu,
  MenuItem,
  SearchField,
  Segmented,
  Select,
  Toolbar,
} from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ActorAvatar, AgentAvatar } from "@/components/AgentAvatar";
import { fileSaver } from "@/components/artifacts/fileSaver";
import { DetailsLink } from "@/components/details-link";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { SidePanel } from "@/components/SidePanel";
import { useDirectory } from "@/hooks/useDirectory";
import { useEscClose } from "@/hooks/useEscClose";
import { useRightHandLook } from "@/hooks/useRightHandLook";
import { useToast } from "@/lib/toast";
import "@/components/threads/threads.css";
import "./audit.css";

/**
 * Configurações › Auditoria: the org's audit log as one list by day, a sentence per row (who, what, how it
 * ended; words in `@talos/client/lib/audit`), shortcuts on top; a row opens the same panel as a thread
 * in the chat, with what was sent (secrets masked), why it was refused, the approval and the secret. A search, a
 * period and an export of what is on screen (docs/adr/doug-0136-guardrails-and-governance.md).
 */

const ANY = "any";
/** How long the search waits after the last key before it asks the server. */
export const AUDIT_SEARCH_WAIT_MS = 250;

/** The search's words once typing stops for `AUDIT_SEARCH_WAIT_MS`. */
function useSettled(value: string) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (value === settled) return;
    // Cleared at once: an empty search never waits.
    if (!value.trim()) {
      setSettled(value);
      return;
    }
    const id = setTimeout(() => setSettled(value), AUDIT_SEARCH_WAIT_MS);
    return () => clearTimeout(id);
  }, [value, settled]);
  return settled;
}

export function AuditSection({ agent }: { agent?: string }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const dir = useDirectory(org.id);
  const look = useRightHandLook();
  const [show, setShow] = useState<AuditShow>("all");
  const [agentId, setAgentId] = useState(agent ?? ANY);
  const [openId, setOpenId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const q = useSettled(search);
  // The period with the moment it was picked, so the query (and its cache key) stays the same between renders.
  const [period, setPeriod] = useState<{ range: AuditRange; now: Date }>(() => ({ range: "all", now: new Date() }));
  // A bulk operation opened to its rows (docs/adr/doug-0152-auditable-ai-governance.md): its own list until closed.
  const [operation, setOperation] = useState<{ id: string; label: string } | null>(null);
  const query = operation
    ? { operation: operation.id }
    : auditQueryOf(show, agentId === ANY ? null : agentId, { q, range: period.range, now: period.now });
  const audit = useAudit(org.id, query);
  const integrity = useAuditIntegrity(org.id);
  const filtered = show !== "all" || agentId !== ANY || q.trim() !== "" || period.range !== "all";
  const exportAs = (format: "csv" | "json") =>
    fileSaver.save(
      api.orgs.auditExportUrl(org.id, { ...query, format }),
      `audit-${new Date().toISOString().slice(0, 10)}.${format}`,
    );
  const rows = useMemo(() => audit.data?.pages.flatMap((p) => p.rows) ?? [], [audit.data]);
  const open = rows.find((r) => r.id === openId) ?? null;

  const agentOptions = [
    // A glyph the list centres in the faces' 32px column, so every name starts on one edge.
    { value: ANY, label: t("audit.anyAgent"), leading: <Icon name="members" size={18} className="muted" /> },
    ...dir.agents.map((a) => ({
      value: a.id,
      label: a.name,
      leading: <AgentAvatar agentId={a.id} name={a.name} size="sm" />,
    })),
  ];

  // The rows by day, as the list shows them: each day a group under its heading.
  const days: [string, AuditRow[]][] = [];
  for (const row of rows) {
    const label = dayLabel(t, i18n.language, row.at);
    const last = days.at(-1);
    if (last?.[0] === label) last[1].push(row);
    else days.push([label, [row]]);
  }
  return (
    <section className="audit" aria-label={t("settings.section.audit")}>
      <Toolbar
        label={t("audit.filters")}
        actions={
          show !== "people" &&
          show !== "settings" && (
            <Select
              size="sm"
              value={agentId}
              onValueChange={setAgentId}
              options={agentOptions}
              aria-label={t("audit.agent")}
              className="audit__agent"
            />
          )
        }
      >
        <Segmented
          label={t("audit.filters")}
          value={show}
          onValueChange={setShow}
          options={AUDIT_SHOWS.map((s) => ({ value: s, label: t(`audit.filter.${s}`) }))}
        />
      </Toolbar>
      {/* The search, the period and the export of what is on screen: a bar of their own under the views, since the five
          views and the agent already fill a row at a settings column's width (ADR doug-0136). */}
      <search className="audit__find" aria-label={t("audit.search")}>
        <Toolbar
          search={
            <SearchField
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onClear={() => setSearch("")}
              clearLabel={t("filters.clearSearch")}
              aria-label={t("audit.search")}
              placeholder={t("audit.searchPlaceholder")}
            />
          }
          actions={
            <>
              <Select
                size="sm"
                value={period.range}
                onValueChange={(range) => setPeriod({ range: range as AuditRange, now: new Date() })}
                options={AUDIT_RANGES.map((r) => ({ value: r, label: t(`audit.range.${r}`) }))}
                aria-label={t("audit.range.label")}
                align="end"
              />
              <Menu
                align="end"
                label={t("audit.export.label")}
                trigger={
                  <Button
                    size="sm"
                    iconOnly
                    icon="download"
                    aria-label={t("audit.export.label")}
                    title={t("audit.export.hint")}
                  />
                }
              >
                <MenuItem icon="download" onSelect={() => exportAs("csv")}>
                  {t("audit.export.csv")}
                </MenuItem>
                <MenuItem icon="download" onSelect={() => exportAs("json")}>
                  {t("audit.export.json")}
                </MenuItem>
              </Menu>
              <Button
                size="sm"
                icon="shield"
                loading={integrity.isPending}
                onClick={() => integrity.mutate()}
                title={t("audit.integrity.hint")}
              >
                {t("audit.integrity.check")}
              </Button>
            </>
          }
        />
      </search>
      <IntegrityResult state={integrity} />
      {operation && (
        <div className="audit__operation">
          <span className="audit__operation-lead ac-iconline">
            <Icon name="layers" size={16} />
            <span className="audit__operation-text">{t("audit.operation.showing", { name: operation.label })}</span>
          </span>
          <Button size="sm" variant="ghost" icon="close" onClick={() => setOperation(null)}>
            {t("audit.operation.back")}
          </Button>
        </div>
      )}

      {audit.isPending ? (
        <LoadingList count={6} trailing />
      ) : audit.isError ? (
        <ErrorState error={audit.error} onRetry={() => void audit.refetch()} />
      ) : rows.length === 0 ? (
        !filtered ? (
          <EmptyState size="page" agent={look} mood="deal" title={t("audit.emptyTitle")}>
            {t("audit.empty")}
          </EmptyState>
        ) : (
          <EmptyState
            size="panel"
            actions={
              <Button
                onClick={() => {
                  setShow("all");
                  setAgentId(ANY);
                  setSearch("");
                  setPeriod({ range: "all", now: new Date() });
                }}
              >
                {t("filters.clearAll")}
              </Button>
            }
          >
            {t("audit.emptyFiltered")}
          </EmptyState>
        )
      ) : (
        <div className="ac-groups">
          {days.map(([label, list]) => (
            <div key={label}>
              <GroupHeading level={3} title={label} />
              <ul className="audit__list">
                {list.map((row) => (
                  <li key={row.id}>
                    <button
                      type="button"
                      className="audit-row"
                      aria-pressed={row.id === openId}
                      onClick={() => setOpenId(row.id)}
                    >
                      <Face row={row} />
                      <span className="audit-row__text">
                        <span className="audit-row__title">
                          <Sentence row={row} />
                        </span>
                        <span className="audit-row__sub">
                          {[
                            row.annotations.length ? t("audit.annotation.marker") : null,
                            auditSubLine(t, row),
                            auditSystemReason(t, row),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </span>
                      </span>
                      <OutcomeChip row={row} />
                      <time className="audit-row__time" dateTime={row.at}>
                        {formatTime(i18n.language, row.at)}
                      </time>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      {audit.hasNextPage && (
        <div className="audit__more">
          <Button loading={audit.isFetchingNextPage} onClick={() => void audit.fetchNextPage()}>
            {t("audit.loadMore")}
          </Button>
        </div>
      )}
      {open && (
        <AuditPanel
          row={open}
          onClose={() => setOpenId(null)}
          onOpenOperation={(id, label) => {
            setOpenId(null);
            setOperation({ id, label });
          }}
        />
      )}
    </section>
  );
}

// ── Pieces ─────────────────────────────────────────────────────────────────

function Sentence({ row }: { row: AuditRow }) {
  const { t, i18n } = useTranslation();
  const { name, text } = auditSentence(t, row, i18n.language);
  if (!name) return <>{text}</>;
  return (
    <>
      <strong>{name}</strong> {text}
    </>
  );
}

/** What "Verificar integridade" found: one line that it holds, or where it breaks (ADR doug-0152). */
function IntegrityResult({ state }: { state: ReturnType<typeof useAuditIntegrity> }) {
  const { t } = useTranslation();
  if (state.isError)
    return (
      <p className="audit__integrity audit__integrity--broken" role="status">
        <span className="ac-iconline">
          <Icon name="alert" size={16} />
          <span>{t("audit.integrity.failed")}</span>
        </span>
      </p>
    );
  if (!state.data) return null;
  const said = auditIntegrityText(t, state.data);
  // Only the latest rows were walked (doug-0152): the whole chain on request.
  const partial = state.data.fromSeq > 1;
  return (
    <p className={`audit__integrity${said.ok ? "" : " audit__integrity--broken"}`} role="status">
      <span className="ac-iconline">
        <Icon name={said.ok ? "check" : "alert"} size={16} />
        <span>{said.lines.join(" ")}</span>
      </span>
      {partial && (
        <Button size="sm" variant="ghost" loading={state.isPending} onClick={() => state.mutate({ full: true })}>
          {t("audit.integrity.checkAll")}
        </Button>
      )}
    </p>
  );
}

function Face({ row, size = "sm" }: { row: AuditRow; size?: "xs" | "sm" }) {
  const { t } = useTranslation();
  const name = auditActorName(t, row);
  if (row.actor.type === "system" || row.actor.type === "routine" || !row.actor.id) {
    return (
      <span className={`audit-face audit-face--${size}`} aria-hidden="true">
        <Icon name="settings" size={size === "xs" ? 14 : 16} />
      </span>
    );
  }
  return <ActorAvatar actor={{ type: row.actor.type, id: row.actor.id }} name={name} size={size} />;
}

/** Each mark of the shared outcome (`auditOutcome`) as this app's icon. */
const MARK_ICON: Record<AuditMark, ChipProps["icon"]> = {
  check: "check",
  block: "block",
  clock: "clock",
  stop: "stop",
  alert: "alert",
  waiting: "waiting",
};

function OutcomeChip({ row }: { row: AuditRow }) {
  const { t } = useTranslation();
  const look = auditOutcome(t, row);
  if (!look) return null;
  const tone = look.mood === "done" || look.mood === "waiting" ? look.mood : undefined;
  const mood = look.mood === "refused" || look.mood === "failed" ? `audit-chip--${look.mood}` : undefined;
  return (
    <Chip icon={MARK_ICON[look.mark]} tone={tone} className={mood}>
      {look.text}
    </Chip>
  );
}

// ── The panel (same as a thread's beside its channel) ───────────────────────

function AuditPanel({
  row,
  onClose,
  onOpenOperation,
}: {
  row: AuditRow;
  onClose: () => void;
  onOpenOperation: (id: string, label: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  useEscClose(onClose);
  const name = auditActorName(t, row);
  const operationText = auditOperationText(t, row);
  const systemReason = auditSystemReason(t, row);
  const reason = auditReason(t, row);
  const isCall = row.action === TOOL_CALL;
  const where = auditWhere(t, row);
  const connector = auditStr(row.details.connector);
  const look = auditOutcome(t, row);

  const facts: [string, ReactNode][] = [];
  if (isCall) {
    const behind = auditStr(row.details.behind);
    const routine = auditRoutine(row);
    if (behind === "person" && row.onBehalfOf) {
      facts.push([
        t("audit.panel.asked"),
        <span key="asked" className="audit-panel__who">
          <ActorAvatar actor={{ type: "person", id: row.onBehalfOf.id }} name={row.onBehalfOf.name ?? ""} size="xs" />
          {row.onBehalfOf.name ?? t("audit.removed")}
        </span>,
      ]);
    } else if (behind === "routine") {
      facts.push([
        t("audit.panel.asked"),
        routine ? t("audit.panel.routine", { name: routine }) : t("audit.behind.routineAny"),
      ]);
    } else if (behind === "unattended") {
      facts.push([
        t("audit.panel.asked"),
        <span key="nobody" className="muted">
          {t("audit.panel.nobody")}
        </span>,
      ]);
    }
  }
  if (where && row.channel) {
    facts.push([
      t("audit.panel.where"),
      <Link key="where" to="/org/$orgId/c/$channelId" params={{ orgId: org.id, channelId: row.channel.id }}>
        {where}
      </Link>,
    ]);
  }
  if (connector) facts.push([t("audit.panel.via"), connector]);
  if (row.approval) facts.push([t("audit.panel.approval"), auditApprovalText(t, row.approval)]);
  else if (auditUnasked(row))
    facts.push([t("audit.panel.approval"), t("audit.panel.unasked", { level: t("approvalsLevel.never.title") })]);
  if (row.secret) facts.push([t("audit.panel.secret"), auditSecretText(t, row.secret)]);
  facts.push([t("audit.panel.when"), whenAt(t, i18n.language, row.at)]);
  // A name cut on the line, whole here.
  const hintFull = auditHintFull(t, row);
  if (hintFull && hintFull !== auditHint(t, row)) facts.push([t("audit.actor.fullName"), hintFull]);
  if (systemReason) facts.push([t("audit.actor.why"), auditStr(row.details.reason) ?? systemReason]);

  const input = isCall ? (row.details.input as Record<string, unknown> | undefined) : undefined;
  const parsedChange = isCall ? null : auditDiffEntries(row.details);
  const changeDiffs = parsedChange?.diffs;
  const changeDetails = parsedChange?.remaining;
  const dlp = auditDlp(t, row);
  const hiddenHosts = auditHiddenHosts(row);
  const reasonKey = auditReasonKey(row);
  const said = auditToolSaid(row);

  return (
    <SidePanel className="audit-panel" label={t("audit.panel.label")} onClose={onClose}>
      <header className="channel__header thread-head thread-head--panel">
        <span className="thread-head__who" aria-hidden="true">
          <Face row={row} />
        </span>
        <div className="thread-head__text">
          <h1 className="channel__title thread-title">
            <span className="thread-title__text">
              {operationText ?? auditHint(t, row) ?? auditPhrase(t, row, i18n.language)}
            </span>
          </h1>
          <span className="channel__topic thread-head__meta">
            <span className="thread-head__where">{auditCut(name)}</span>
            <span>·</span>
            <span>{whenAt(t, i18n.language, row.at)}</span>
          </span>
        </div>
        <Menu
          align="end"
          label={t("audit.panel.more")}
          trigger={<Button size="sm" variant="ghost" iconOnly icon="more" aria-label={t("audit.panel.more")} />}
        >
          <MenuItem
            icon="copy"
            onSelect={async () => {
              await navigator.clipboard?.writeText(row.id);
              toast.show(t("audit.panel.copied"));
            }}
          >
            {t("audit.panel.copyLink")}
          </MenuItem>
        </Menu>
        <Button size="sm" variant="ghost" iconOnly icon="close" aria-label={t("common.close")} onClick={onClose} />
      </header>

      <div className="thread-panel__page audit-panel__body">
        <p className="audit-panel__lead">
          <Sentence row={row} />
        </p>
        {look && (
          <div>
            <OutcomeChip row={row} />
          </div>
        )}
        {reason && (
          <div className={`audit-panel__reason ac-iconline audit-panel__reason--${reasonKey}`}>
            <Icon name={reasonKey === "refused" ? "block" : reasonKey === "failed" ? "alert" : "info"} size={16} />
            <span>
              <strong>{t(`audit.panel.reason.${reasonKey}`)}:</strong> {reason}
            </span>
          </div>
        )}
        {row.operation && row.operationId && (
          <div>
            <Button
              icon="layers"
              onClick={() => onOpenOperation(row.operationId ?? "", operationText ?? row.operation?.summary ?? "")}
            >
              {t("audit.operation.open", { n: row.operation.count })}
            </Button>
          </div>
        )}
        {row.annotations.map((a) => (
          <div key={a.id} className="audit-panel__reason audit-panel__reason--other ac-iconline">
            <Icon name="info" size={16} />
            <span>
              <strong>{t("audit.annotation.title", { when: whenAt(t, i18n.language, a.at) })}:</strong>{" "}
              {auditAnnotationText(t, a)}
            </span>
          </div>
        ))}
        <dl className="audit-panel__facts">
          {facts.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        {input && Object.keys(input).length > 0 && (
          <div className="audit-panel__sent">
            <h4>{t("audit.panel.sent")}</h4>
            <KeyValues entries={Object.entries(input)} />
            <p className="audit-panel__hint">{t("audit.panel.sentHint")}</p>
          </div>
        )}
        {dlp && (
          <div className="audit-panel__sent audit-dlp">
            <h4>{t("governance.incidents.kind.dlp")}</h4>
            {dlp.action && (
              <p className="audit-dlp__action ac-iconline">
                <Icon name="lock" size={16} />
                <span>{dlp.action}</span>
              </p>
            )}
            {dlp.findings.length > 0 && (
              <ul className="audit-dlp__list">
                {dlp.findings.map((f) => (
                  <li key={f.detector} className="audit-dlp__finding">
                    <span className="audit-dlp__name">
                      {t("governance.dlp.tester.count", { detector: f.label, count: f.count })}
                    </span>
                    {f.samples.length > 0 && (
                      <span className="audit-dlp__samples" title={t("governance.dlp.tester.samples")}>
                        {f.samples.map((sample) => (
                          <code key={sample}>{sample}</code>
                        ))}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {hiddenHosts.length > 0 && (
          <div className="audit-panel__sent audit-hidden">
            <h4>{t("governance.incidents.kind.prompt_injection")}</h4>
            <div className="audit-hidden__hosts">
              {hiddenHosts.map((host) => (
                <Chip key={host} icon="alert">
                  {host}
                </Chip>
              ))}
            </div>
          </div>
        )}
        {changeDiffs && changeDiffs.length > 0 && (
          <div className="audit-panel__sent audit-diff">
            <h4>{t("audit.panel.changes")}</h4>
            <DiffList entries={changeDiffs} />
          </div>
        )}
        {changeDetails && changeDetails.length > 0 && (
          <div className="audit-panel__sent">
            <h4>{t("audit.panel.details")}</h4>
            <KeyValues entries={changeDetails} />
          </div>
        )}
        <details className="audit-panel__tech">
          <summary>
            <Icon name="chevronRight" size={14} />
            {t("audit.panel.tech")}
          </summary>
          <dl>
            <dt>{t("audit.panel.techAction")}</dt>
            <dd>{row.action}</dd>
            {isCall && row.target.id && (
              <>
                <dt>{t("audit.panel.techTool")}</dt>
                <dd>{row.target.id}</dd>
              </>
            )}
            {auditStr(row.details.kind) && (
              <>
                <dt>{t("audit.panel.techKind")}</dt>
                <dd>{auditStr(row.details.kind)}</dd>
              </>
            )}
            {said && (
              <>
                <dt>{t("audit.panel.techSaid")}</dt>
                <dd>{said}</dd>
              </>
            )}
            {row.runId && (
              <>
                <dt>{t("audit.panel.techRun")}</dt>
                <dd>{row.runId}</dd>
              </>
            )}
            <dt>{t("audit.panel.techId")}</dt>
            <dd>{row.id}</dd>
            {row.seq !== null && (
              <>
                <dt>{t("audit.integrity.seq")}</dt>
                <dd>{row.seq}</dd>
              </>
            )}
            {row.hash && (
              <>
                <dt>{t("audit.integrity.hash")}</dt>
                <dd>{row.hash}</dd>
              </>
            )}
          </dl>
        </details>
      </div>

      {(row.channel || row.approval?.status === "pending") && (
        <footer className="audit-panel__foot">
          {row.approval?.status === "pending" && (
            <Button asChild variant="primary" icon="waiting">
              <DetailsLink item={{ kind: "approval", id: row.approval.id }}>
                {t("audit.panel.openApproval")}
              </DetailsLink>
            </Button>
          )}
          {row.channel && (
            <Button asChild icon="message">
              <Link to="/org/$orgId/c/$channelId" params={{ orgId: org.id, channelId: row.channel.id }}>
                {t("audit.panel.openConversation")}
              </Link>
            </Button>
          )}
        </footer>
      )}
    </SidePanel>
  );
}

function AuditCellValue({ value }: { value: unknown }) {
  const { t } = useTranslation();
  if (value === AUDIT_HIDDEN) {
    return (
      <span className="audit-kv__hidden">
        <Icon name="lock" size={14} />
        {t("audit.panel.hidden")}
      </span>
    );
  }
  if (value === null || value === undefined || value === "") {
    return <span className="audit-diff__empty">{t("audit.panel.emptyValue")}</span>;
  }
  return <>{auditValueText(value)}</>;
}

function DiffList({ entries }: { entries: AuditDiffEntry[] }) {
  const { t } = useTranslation();
  return (
    <ul className="audit-diff__list">
      {entries.map((entry) => (
        <li
          key={`${entry.field ?? "value"}:${auditValueText(entry.before)}:${auditValueText(entry.after)}`}
          className="audit-diff__row"
        >
          {entry.field && <span className="audit-diff__field">{humanize(entry.field)}</span>}
          <div className="audit-diff__pair">
            <span className="audit-diff__before">
              <span className="ac-visually-hidden">{`${t("audit.panel.before")}: `}</span>
              <AuditCellValue value={entry.before} />
            </span>
            <span className="audit-diff__arrow" aria-hidden="true">
              →
            </span>
            <span className="audit-diff__after">
              <span className="ac-visually-hidden">{`${t("audit.panel.after")}: `}</span>
              <AuditCellValue value={entry.after} />
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function KeyValues({ entries }: { entries: [string, unknown][] }) {
  return (
    <dl className="audit-kv">
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt>{humanize(k)}</dt>
          <dd>
            <AuditCellValue value={v} />
          </dd>
        </div>
      ))}
    </dl>
  );
}
