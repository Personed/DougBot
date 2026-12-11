import {
  type CliMcpEngineId,
  type CliMcpEngineView,
  type CliMcpServerView,
  type Machine,
  type MachineMcpsView,
  useCheckMachineMcps,
  useMachineMcps,
  useMachines,
  useToggleMachineMcp,
} from "@talos/client";
import {
  CLI_MCP_ENGINE_NAMES,
  CLI_MCP_ENGINE_ORDER,
  CLI_MCP_FILES,
  CLI_MCP_LOGOS,
  divergenceFor,
  divergencesOf,
  groupClaudeMcps,
  osScopeLabel,
  serverOn,
  serverVisual,
} from "@talos/client/lib/cli-mcps";
import { errorText } from "@talos/client/lib/errors";
import { relativeTime } from "@talos/client/lib/format";
import {
  Alert,
  Button,
  Chip,
  type ChipTone,
  EmptyState,
  FoldRow,
  GroupHeading,
  Icon,
  type IconName,
  List,
  ProviderLogo,
  Select,
  Switch,
  Toolbar,
} from "@talos/ui";
import { Link, useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import { AddCliMcpDialog } from "./AddCliMcpDialog";
import { CliMcpAuthDialog } from "./CliMcpAuthDialog";
import { CliMcpDiffDialog } from "./CliMcpDiffDialog";
import { CliMcpErrorDialog } from "./CliMcpErrorDialog";
import { RemoveCliMcpDialog } from "./RemoveCliMcpDialog";
import "./cli-mcps.css";

/** Where the Claude account's connectors are managed, when a row names none of its own. */
const CLAUDE_CONNECTORS = "https://claude.ai/customize/connectors";

const TONE: Record<ReturnType<typeof serverVisual>["tone"], { tone: ChipTone; icon: IconName }> = {
  ok: { tone: "done", icon: "check" },
  warn: { tone: "waiting", icon: "lock" },
  bad: { tone: "neutral", icon: "alert" },
  muted: { tone: "neutral", icon: "pause" },
};

/** What a row opened: the error, the sign-in, the diff or the removal of one server. */
type Opened =
  | { kind: "error"; engine: CliMcpEngineId; server: CliMcpServerView }
  | { kind: "auth"; engine: CliMcpEngineId; server: CliMcpServerView }
  | { kind: "diff"; name: string }
  | { kind: "remove"; engine: CliMcpEngineId; server: CliMcpServerView };

/**
 * MCPs das CLIs (docs/adr/doug-0152-cli-mcps.md): one computer's coding CLIs (Claude Code, Codex, OpenCode), each
 * with the MCP servers it loads and where each comes from, a switch per server for the workspace's own turns, and the
 * CLIs' own files changed from here by who may (its owner, an admin on this server's own computer).
 */
export function CliMcpsSection({ machineId }: { machineId?: string }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const machines = useMachines(org.id);
  const list = machines.data ?? [];
  const picked = pickComputer(list, machineId);
  const view = useMachineMcps(org.id, picked?.id);
  const check = useCheckMachineMcps(org.id, picked?.id);
  const [adding, setAdding] = useState(false);
  const [opened, setOpened] = useState<Opened | null>(null);

  if (machines.isLoading) return <LoadingList count={3} trailing />;
  if (machines.isError && !machines.data)
    return <ErrorState error={machines.error} onRetry={() => void machines.refetch()} />;
  if (!picked)
    return (
      <EmptyState
        icon="computer"
        title={t("cliMcps.state.none")}
        actions={
          <Button asChild>
            <Link to="/org/$orgId/settings/$section" params={{ orgId: org.id, section: "devices" }}>
              {t("cliMcps.state.connect")}
            </Link>
          </Button>
        }
      />
    );

  const data = view.data;
  const ready = data?.state === "ready";
  const choose = (id: string) =>
    void navigate({
      to: "/org/$orgId/settings/$section",
      params: { orgId: org.id, section: "mcps" },
      search: { machine: id },
      replace: true,
    });
  const installed = (data?.snapshot?.engines ?? []).filter((e) => e.installed);

  return (
    <div className="ac-groups cmcp">
      <Toolbar
        size="sm"
        actions={
          <>
            {data?.state !== "system_mode" && data?.state !== "outdated" && (
              <Button
                size="sm"
                icon="refresh"
                loading={check.isPending}
                disabled={!picked.online || check.isPending}
                onClick={() => check.mutate(undefined)}
              >
                {check.isPending ? t("cliMcps.checking") : t("cliMcps.check")}
              </Button>
            )}
            {data?.can.write && ready && installed.length > 0 && (
              <Button size="sm" variant="primary" icon="plus" onClick={() => setAdding(true)}>
                {t("cliMcps.add")}
              </Button>
            )}
          </>
        }
      >
        {list.length > 1 && (
          <Select
            size="sm"
            aria-label={t("cliMcps.computer")}
            value={picked.id}
            onValueChange={choose}
            options={list.map((m) => ({ value: m.id, label: m.name }))}
          />
        )}
      </Toolbar>
      {/* The check's own failure (the computer went away, it took too long): said once over the list it kept. */}
      {check.error && <Alert>{errorText(t, check.error)}</Alert>}
      {view.isLoading ? (
        <LoadingList count={3} trailing />
      ) : view.isError && !data ? (
        <ErrorState error={view.error} onRetry={() => void view.refetch()} />
      ) : data ? (
        <Body view={data} onOpen={setOpened} onCheck={() => check.mutate(undefined)} />
      ) : null}
      {data && adding && <AddCliMcpDialog view={data} onClose={() => setAdding(false)} />}
      {data && opened?.kind === "error" && (
        <CliMcpErrorDialog
          computer={data.machine.name}
          engine={opened.engine}
          server={opened.server}
          checking={check.isPending}
          onCheck={() => check.mutate(undefined)}
          onClose={() => setOpened(null)}
        />
      )}
      {data && opened?.kind === "auth" && (
        <CliMcpAuthDialog computer={data.machine.name} server={opened.server} onClose={() => setOpened(null)} />
      )}
      {data && opened?.kind === "remove" && (
        <RemoveCliMcpDialog view={data} engine={opened.engine} server={opened.server} onClose={() => setOpened(null)} />
      )}
      {data && opened?.kind === "diff" && (
        <CliMcpDiffDialog view={data} initialName={opened.name} onClose={() => setOpened(null)} />
      )}
    </div>
  );
}

/**
 * The computer the section opens on: the one asked for, else an online one whose CLIs are a person's own (not the
 * workspace's managed computer, not one where each agent is its own user), else any online one, else the first.
 */
export function pickComputer<M extends Pick<Machine, "id" | "online" | "kind" | "mode">>(
  list: readonly M[],
  machineId?: string,
): M | undefined {
  return (
    list.find((m) => m.id === machineId) ??
    list.find((m) => m.online && m.kind !== "managed" && m.mode !== "system") ??
    list.find((m) => m.online) ??
    list[0]
  );
}

/** The state of the list, then each CLI's servers. */
function Body({ view, onOpen, onCheck }: { view: MachineMcpsView; onOpen: (o: Opened) => void; onCheck: () => void }) {
  const { t } = useTranslation();
  const name = view.machine.name;
  const snapshot = view.snapshot;
  const engines = CLI_MCP_ENGINE_ORDER.map((id) => snapshot?.engines.find((e) => e.engine === id)).filter(
    (e): e is CliMcpEngineView => e !== undefined,
  );
  const note = (words: string, retry?: boolean) => (
    <div className="cmcp-note ac-actline">
      <Alert tone="neutral" icon="info">
        {words}
      </Alert>
      {retry && (
        <Button size="sm" onClick={onCheck}>
          {t("common.retry")}
        </Button>
      )}
    </div>
  );
  if (view.state === "system_mode") return note(t("cliMcps.state.systemMode", { name }));
  if (view.state === "outdated") return note(t("cliMcps.state.outdated", { name }));
  if (view.state === "offline" && !snapshot) return note(t("cliMcps.state.offlineEmpty", { name }));
  if (view.state === "error" && !snapshot) return note(t("cliMcps.state.error", { name }), true);
  const none = engines.every((e) => !e.installed);
  const divergences = divergencesOf(view);
  const firstDiff = divergences[0];
  return (
    <>
      {view.state === "offline" && note(t("cliMcps.state.offline", { name }))}
      {view.state === "error" && note(t("cliMcps.state.error", { name }), true)}
      {firstDiff && (
        <div className="cmcp-note ac-actline">
          <Alert tone="neutral" icon="alert">
            {t("cliMcps.diff.banner", { names: divergences.map((d) => d.name).join(", ") })}
          </Alert>
          <Button size="sm" onClick={() => onOpen({ kind: "diff", name: firstDiff.name })}>
            {t("cliMcps.diff.see")}
          </Button>
        </div>
      )}
      {none ? (
        note(t("cliMcps.state.noCli", { name }))
      ) : (
        <>
          {!view.can.write && view.state === "ready" && (
            <p className="small muted">{t("cliMcps.state.readOnly", { name })}</p>
          )}
          {!view.can.turnOn && <p className="small muted">{t("cliMcps.onOwnerOnly")}</p>}
          <List className="cmcp-engines">
            {engines.map((e) => (
              <EngineFold key={e.engine} view={view} engine={e} onOpen={onOpen} />
            ))}
          </List>
        </>
      )}
    </>
  );
}

/** One CLI, folded under its line: its logo and name, how many servers, when they were last checked. */
function EngineFold({
  view,
  engine,
  onOpen,
}: {
  view: MachineMcpsView;
  engine: CliMcpEngineView;
  onOpen: (o: Opened) => void;
}) {
  const { t, i18n } = useTranslation();
  const os = osScopeLabel(view.machine.os ?? view.snapshot?.platform);
  const here = t(`cliMcps.group.${os === "mac" ? "mac" : os === "windows" ? "windows" : "computer"}`);
  const file = (fallback: string) => <code className="ac-inlinecode">{engine.configPath ?? fallback}</code>;
  const rows = (servers: CliMcpServerView[]) => (
    <ul className="cmcp-rows">
      {servers.map((s) => (
        <ServerRow key={s.id} view={view} engine={engine.engine} server={s} onOpen={onOpen} />
      ))}
    </ul>
  );
  const group = (
    title: ReactNode,
    note: ReactNode,
    servers: CliMcpServerView[],
    empty: ReactNode,
    aside?: ReactNode,
  ) => (
    <section className="cmcp-group">
      <GroupHeading level={3} title={title} note={note} aside={aside} />
      {servers.length > 0 ? rows(servers) : <p className="cmcp-empty">{empty}</p>}
    </section>
  );
  const builtIn = (
    <p className="cmcp-builtin ac-iconline">
      <Icon name="bolt" size={16} />
      <span>
        <b>{t("cliMcps.group.builtIn")}</b> {t("cliMcps.group.builtInNote")}
      </span>
    </p>
  );
  const files = CLI_MCP_FILES[engine.engine];
  let body: ReactNode;
  // Not installed: the row's end says so; opened, where its servers would go.
  if (!engine.installed)
    body = <p className="cmcp-empty">{t("cliMcps.group.empty", { file: engine.configPath ?? files.user })}</p>;
  else if (engine.engine === "claude") {
    const g = groupClaudeMcps(engine.servers);
    const manage = g.claudeAi.find((s) => s.manageUrl)?.manageUrl ?? CLAUDE_CONNECTORS;
    body = (
      <>
        {g.claudeAi.length > 0 &&
          group(
            t("cliMcps.group.claudeAi"),
            t("cliMcps.group.claudeAiNote"),
            g.claudeAi,
            null,
            <a className="ac-link" href={manage} target="_blank" rel="noreferrer noopener">
              {t("cliMcps.group.manage")}
            </a>,
          )}
        {g.plugins.length > 0 &&
          group(
            t("cliMcps.group.plugins"),
            t("cliMcps.group.pluginsNote"),
            g.plugins.flatMap((p) => p.servers),
            null,
          )}
        {group(
          here,
          file(files.user),
          g.own.filter((s) => s.source === "user"),
          t("cliMcps.group.empty", { file: engine.configPath ?? files.user }),
        )}
        {group(
          t("cliMcps.group.project"),
          <code className="ac-inlinecode">{files.project}</code>,
          g.own.filter((s) => s.source === "project"),
          t("cliMcps.group.empty", { file: files.project }),
        )}
        {builtIn}
      </>
    );
  } else {
    body = (
      <>
        {group(
          here,
          file(files.user),
          engine.servers,
          t("cliMcps.group.empty", { file: engine.configPath ?? files.user }),
        )}
        {builtIn}
      </>
    );
  }
  const count = engine.servers.length;
  const checked = engine.checkedAt
    ? t("cliMcps.checkedAgo", { when: relativeTime(t, i18n.language, engine.checkedAt) })
    : t("cliMcps.neverChecked");
  return (
    <FoldRow
      className="cmcp-engine"
      defaultOpen={engine.engine === "claude"}
      face={<ProviderLogo id={CLI_MCP_LOGOS[engine.engine]} size="sm" off={!engine.installed} />}
      title={
        <>
          <b>{CLI_MCP_ENGINE_NAMES[engine.engine]}</b>
          {engine.installed && (
            <span className="ac-mediarow__num" role="img" aria-label={t("cliMcps.servers", { count })}>
              {count}
            </span>
          )}
        </>
      }
      end={<span className="small muted">{engine.installed ? checked : t("cliMcps.notInstalled")}</span>}
    >
      <div className="cmcp-fold">{body}</div>
    </FoldRow>
  );
}

/** One server: its mark, name and plugin, the command or address it runs, its state with what to do, its switch. */
function ServerRow({
  view,
  engine,
  server: s,
  onOpen,
}: {
  view: MachineMcpsView;
  engine: CliMcpEngineId;
  server: CliMcpServerView;
  onOpen: (o: Opened) => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const toast = useToast();
  const toggle = useToggleMachineMcp(org.id, view.machine.id);
  const on = serverOn(view, engine, s);
  const look = serverVisual(s.status, on);
  const tone = TONE[look.tone];
  // Off in its own file is the CLI's to change: the switch shows it and stays put.
  const may = s.status !== "disabled" && (on ? view.can.turnOff : view.can.turnOn);
  const id = `cmcp-${engine}-${s.id.replace(/[^\w-]/g, "_")}`;
  const diff = divergenceFor(view, engine, s);
  return (
    <li className="cmcp-row ac-mediarow ac-mediarow--row">
      <span className="ac-mediarow__face" aria-hidden="true">
        <ProviderLogo id={s.name} size="chip" />
      </span>
      <span className="ac-mediarow__head">
        <label className="cmcp-row__name" htmlFor={id}>
          {s.name}
        </label>
        {s.plugin && <Chip className="cmcp-row__plugin">{s.plugin}</Chip>}
      </span>
      <span className="ac-mediarow__end">
        <Switch
          id={id}
          checked={on}
          disabled={!may}
          aria-label={t("cliMcps.toggle", { name: s.name })}
          onCheckedChange={(enabled) =>
            toggle.mutate({ engine, serverId: s.id, enabled }, { onError: (e) => toast.show(errorText(t, e), "error") })
          }
        />
      </span>
      <span className="ac-mediarow__body">
        {s.target && <code className="cmcp-row__target">{s.target}</code>}
        <span className="cmcp-row__state ac-acts">
          <Chip icon={tone.icon} tone={tone.tone}>
            {t(`cliMcps.status.${look.key}`)}
          </Chip>
          {on && s.status === "needs_auth" && s.manageUrl && (
            <a className="ac-link" href={s.manageUrl} target="_blank" rel="noreferrer noopener">
              {t("cliMcps.signIn")}
            </a>
          )}
          {on && s.status === "needs_auth" && !s.manageUrl && s.authCommand && (
            <Button size="sm" variant="link" onClick={() => onOpen({ kind: "auth", engine, server: s })}>
              {t("cliMcps.signIn")}
            </Button>
          )}
          {on && s.status === "failed" && (
            <Button size="sm" variant="link" onClick={() => onOpen({ kind: "error", engine, server: s })}>
              {t("cliMcps.seeError")}
            </Button>
          )}
          {diff && (
            <>
              <Chip icon="alert" tone="waiting">
                {t("cliMcps.diff.badge")}
              </Chip>
              <Button size="sm" variant="link" onClick={() => onOpen({ kind: "diff", name: s.name })}>
                {t("cliMcps.diff.compare")}
              </Button>
            </>
          )}
          {s.removable && view.can.write && view.state === "ready" && (
            <Button size="sm" variant="link" onClick={() => onOpen({ kind: "remove", engine, server: s })}>
              {t("common.remove")}
            </Button>
          )}
        </span>
      </span>
    </li>
  );
}
