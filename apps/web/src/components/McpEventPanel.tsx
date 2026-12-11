import type { McpEventFilter, McpEventSubscription, Routine } from "@talos/client";
import { useConnections, useRoutineMcpEventAction, useRoutineMcpEvents } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Chip, Field, Icon, Input, Segmented, Select, Textarea } from "@talos/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";

/**
 * An MCP event routine's subscriptions (docs/adr/doug-0159-mcp-events.md): which connected MCP server it waits on,
 * for which notification, resource or polled tool, with a filter, and whether each one listens now.
 */

type Mode = "notifications" | "resource" | "poll";

/** A filter typed as JSON: null when empty, `false` when it doesn't read. */
function readFilter(text: string): McpEventFilter | null | false {
  if (!text.trim()) return null;
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? (value as McpEventFilter) : false;
  } catch {
    return false;
  }
}

const FILTER_EXAMPLE = '{"equals": {"level": "error"}}';
const RESOURCE_URI_EXAMPLE = ["file:", "", "", "report.md"].join("/");

export function McpEventPanel({ routine }: { routine: Routine }) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const list = useRoutineMcpEvents(org.id, routine.id);
  const action = useRoutineMcpEventAction(org.id, routine.id);
  const connections = useConnections(org.id);
  const servers = (connections.data ?? []).filter((c) => !c.revokedAt && c.serverUrl);
  const [connectionId, setConnectionId] = useState("");
  const [mode, setMode] = useState<Mode>("notifications");
  const [method, setMethod] = useState("*");
  const [resourceUri, setResourceUri] = useState("");
  const [pollTool, setPollTool] = useState("");
  const [minutes, setMinutes] = useState("5");
  const [filterText, setFilterText] = useState("");
  const filter = readFilter(filterText);
  const chosen = connectionId || servers[0]?.id || "";

  if (!list.data)
    return list.isError ? (
      <ErrorState error={list.error} onRetry={() => void list.refetch()} />
    ) : (
      <LoadingList count={1} avatar={false} />
    );

  const when = (iso: string) => new Date(iso).toLocaleString(i18n.language, { dateStyle: "short", timeStyle: "short" });
  const add = () => {
    if (!chosen || filter === false) return;
    action.mutate(
      {
        kind: "add",
        input: {
          connectionId: chosen,
          method:
            mode === "resource" ? "notifications/resources/updated" : mode === "poll" ? "*" : method.trim() || "*",
          resourceUri: mode === "resource" ? resourceUri.trim() : null,
          pollTool: mode === "poll" ? pollTool.trim() : null,
          pollIntervalSeconds: mode === "poll" ? Math.round(Number(minutes) * 60) : null,
          filter,
        },
      },
      {
        onSuccess: () => {
          setResourceUri("");
          setPollTool("");
          setFilterText("");
        },
      },
    );
  };
  const what = (s: McpEventSubscription) =>
    s.pollTool
      ? t("routines.mcpEvents.polls", {
          tool: s.pollTool,
          minutes: Math.round((s.pollIntervalSeconds ?? 300) / 60),
        })
      : s.resourceUri
        ? s.resourceUri
        : s.method;

  return (
    <div className="routine-hook">
      <p className="small muted">{t("routines.mcpEvents.intro")}</p>
      <div className="routine-hook__part">
        {list.data.length === 0 ? (
          <p className="small muted">{t("routines.mcpEvents.empty")}</p>
        ) : (
          <ul className="routine-ahead" aria-label={t("routines.mcpEvents.title")}>
            {list.data.map((s) => {
              const doing = action.isPending ? action.variables : undefined;
              const busy = (kind: "reconnect" | "remove") => doing?.kind === kind && doing.subscriptionId === s.id;
              return (
                <li key={s.id} className="routine-details__where routine-ahead__item">
                  <span className="routine-details__where-icon">
                    <Icon name={s.lastError ? "alert" : "plug"} size={16} />
                  </span>
                  <span className="routine-ahead__text">
                    <span className="routine-ahead__title ac-captop">
                      {s.connectionName} · <code>{what(s)}</code>
                    </span>
                    <small>
                      <Chip tone={s.listening ? "done" : "waiting"}>
                        {t(s.listening ? "routines.mcpEvents.listening" : "routines.mcpEvents.waiting")}
                      </Chip>{" "}
                      {s.lastEventAt && t("routines.mcpEvents.lastEvent", { when: when(s.lastEventAt) })}
                    </small>
                    {s.lastError && <small className="muted">{s.lastError}</small>}
                  </span>
                  <span className="ac-acts ac-captop">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      icon="refresh"
                      loading={busy("reconnect")}
                      onClick={() => action.mutate({ kind: "reconnect", subscriptionId: s.id })}
                    >
                      {t("routines.mcpEvents.reconnect")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      loading={busy("remove")}
                      onClick={() => action.mutate({ kind: "remove", subscriptionId: s.id })}
                    >
                      {t("routines.mcpEvents.remove")}
                    </Button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {servers.length === 0 ? (
        <p className="small muted">{t("routines.mcpEvents.noServers")}</p>
      ) : (
        <div className="routine-hook__part">
          <Field label={t("routines.mcpEvents.server")} id="mcp-event-server">
            <Select
              value={chosen}
              onValueChange={setConnectionId}
              options={servers.map((c) => ({ value: c.id, label: c.label }))}
            />
          </Field>
          <Field label={t("routines.mcpEvents.mode")} group>
            <Segmented
              label={t("routines.mcpEvents.mode")}
              value={mode}
              onValueChange={setMode}
              options={(["notifications", "resource", "poll"] as const).map((v) => ({
                value: v,
                label: t(`routines.mcpEvents.modes.${v}`),
              }))}
            />
          </Field>
          {mode === "notifications" && (
            <Field
              label={t("routines.mcpEvents.method")}
              id="mcp-event-method"
              hint={{
                name: t("common.about", { label: t("routines.mcpEvents.method") }),
                text: t("routines.mcpEvents.methodHint"),
              }}
            >
              <Input id="mcp-event-method" value={method} maxLength={200} onChange={(e) => setMethod(e.target.value)} />
            </Field>
          )}
          {mode === "resource" && (
            <Field label={t("routines.mcpEvents.resource")} id="mcp-event-resource">
              <Input
                id="mcp-event-resource"
                value={resourceUri}
                maxLength={2000}
                placeholder={RESOURCE_URI_EXAMPLE}
                onChange={(e) => setResourceUri(e.target.value)}
              />
            </Field>
          )}
          {mode === "poll" && (
            <>
              <Field label={t("routines.mcpEvents.pollTool")} id="mcp-event-tool">
                <Input
                  id="mcp-event-tool"
                  value={pollTool}
                  maxLength={128}
                  onChange={(e) => setPollTool(e.target.value)}
                />
              </Field>
              <Field label={t("routines.mcpEvents.pollEvery")} id="mcp-event-every">
                <Input
                  id="mcp-event-every"
                  type="number"
                  min={1}
                  max={1440}
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value)}
                />
              </Field>
            </>
          )}
          <Field
            label={t("routines.mcpEvents.filter")}
            id="mcp-event-filter"
            hint={{
              name: t("common.about", { label: t("routines.mcpEvents.filter") }),
              text: t("routines.mcpEvents.filterHint"),
            }}
            error={filter === false ? t("routines.mcpEvents.filterInvalid") : undefined}
          >
            <Textarea
              id="mcp-event-filter"
              value={filterText}
              rows={2}
              maxLength={4000}
              placeholder={FILTER_EXAMPLE}
              onChange={(e) => setFilterText(e.target.value)}
            />
          </Field>
          {action.isError && action.variables?.kind === "add" && (
            <p className="small muted" role="alert">
              {errorText(t, action.error, i18n.language)}
            </p>
          )}
          <div className="routine-hook__actions">
            <Button
              type="button"
              size="sm"
              icon="plus"
              disabled={
                filter === false ||
                (mode === "resource" && !resourceUri.trim()) ||
                (mode === "poll" && !pollTool.trim())
              }
              loading={action.isPending && action.variables?.kind === "add"}
              onClick={add}
            >
              {t("routines.mcpEvents.add")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
