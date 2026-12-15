import type { Agent } from "@talos/client";
import { isWaitingHandoff } from "@talos/client";
import { surfaceOf } from "@talos/client/lib/agent-computer";
import { computerName } from "@talos/client/lib/computer";
import { agentGrammar } from "@talos/client/lib/grammar";
import { isPaused } from "@talos/client/lib/machines";
import { isPersonal } from "@talos/client/lib/workspace-mode";
import { Button, EmptyState } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { useAgentComputer } from "@/components/computer/facts";
import { useOpenComputer } from "@/components/computer/open";
import { DesktopView } from "@/components/desktop/DesktopView";
import { LoadingLine } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import "./agent-screen-live.css";

/** How often the pane asks while the screen is not live yet; the live socket carries it after that. */
const POLL_MS = 5_000;

/**
 * Tela in the conversation's pane: the agent's computer itself, live (`DesktopView`), never its browser's page in
 * place of it. Where the computer can show no screen, the empty state says so and opens the computer's dialog, which
 * holds the fix; the browser-only surface stays there too, so this tab never silently becomes Obscura.
 */
export function AgentScreenLive({ agent }: { agent: Agent }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const openComputer = useOpenComputer();
  const view = useAgentComputer(agent, { poll: POLL_MS, runs: true });
  const g = agentGrammar(agent.name);
  if (view.forbidden) {
    return <EmptyState size="panel" icon="lock" title={t("agentComputer.state.forbidden")} />;
  }
  if (!view.ready || !view.facts) return <LoadingLine width={220} />;
  const f = view.facts;
  const computer = computerName(t, org.name, view.machine, isPersonal(org));
  const open = (
    <Button size="sm" icon="eye" onClick={() => openComputer(agent.id)}>
      {t("agentComputer.open")}
    </Button>
  );
  if (surfaceOf(f) !== "screen") {
    return (
      <EmptyState
        size="panel"
        icon="computer"
        title={t("agentComputer.state.noScreen", g)}
        actions={open}
        className="agt-screen-live__empty"
      >
        {t("agentComputer.state.noScreenHelp")}
      </EmptyState>
    );
  }
  const paused = f.edition === "selfhost" && view.machine !== null && isPaused(view.machine);
  const waiting = f.handoff !== null && isWaitingHandoff(f.handoff);
  const canTakeOver = !f.held && !paused && !waiting;
  return (
    <section className="agt-screen-live" aria-label={t("agentComputer.screen", g)}>
      <div className="agt-screen-live__bar">
        <span className="agt-screen-live__title">
          <b>{t("agentComputer.button")}</b>
          <small>{computer}</small>
        </span>
        {open}
      </div>
      <DesktopView
        agentId={agent.id}
        name={agent.name}
        computer={computer}
        edition={f.edition}
        machine={view.machine}
        canTakeOver={canTakeOver}
        working={Boolean(f.working)}
      />
    </section>
  );
}
