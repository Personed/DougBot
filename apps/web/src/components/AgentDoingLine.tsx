import { agentStateOfRun, useApi, useChannels } from "@talos/client";
import { workLine } from "@talos/client/lib/agent-work";
import { lowerFirst } from "@talos/client/lib/format";
import { layWords } from "@talos/client/lib/lay-words";
import { agentStatusText } from "@talos/client/lib/presence";
import { cx } from "@talos/ui";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { runStepWords } from "@/chat/run-step";
import { AgentWorkLine } from "@/components/AgentWorkLine";
import { useOrg } from "@/components/org-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useAgentPresence } from "@/hooks/usePresence";
import { useStreams } from "@/realtime/context";

/**
 * Under an agent's name while it works, as the mock and the sidebar's row (docs/adr/doug-0055-redesign-vidro.md): the
 * green line of what it does ("montando o relatório"), with no dots: the agent's face beside it is alive at work
 * (docs/adr/doug-0083-bot-alive.md); the role line steps aside meanwhile (style sheet). The
 * agent's DM header and the Doug's row in the sidebar draw it (`className` for where it sits). `askStep`: where no
 * conversation of its is open (the phone's Conversas), its step is asked of the server (`ActiveRun.work`), every 10 s
 * while it works there with no line of its own.
 */
export function AgentDoingLine({
  agentId,
  className,
  askStep = false,
}: {
  agentId: string;
  className?: string;
  askStep?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const channels = useChannels(org.id).data;
  const presence = useAgentPresence(agentId);
  const work = presence?.work ?? null;
  // Its run at work here, for its step in lay words when it set no line of its own.
  const run = useStreams((s) =>
    Object.values(s.runs).find((r) => r.agentId === agentId && agentStateOfRun(r) !== "idle"),
  );
  const asked = useAskedStep(
    org.id,
    askStep && work?.state === "working" && !run && !presence?.line ? work : null,
    i18n.language,
  );
  if (!work) return null;
  if (work.state === "working") {
    // What it does, in its own words ("montando o relatório"), else its step, else "trabalhando". No clock.
    const own = presence?.line ? agentStatusText(t, presence.line, i18n.language)?.text : null;
    const step = run ? runStepWords(t, run, i18n.language) : asked;
    return (
      <span
        className={cx("work-line vd-doing", className ?? "channel__topic channel__topic--work")}
        data-tone="working"
      >
        <span className="work-line__words">{own || step || t("agentWork.working")}</span>
      </span>
    );
  }
  const line = workLine(t, i18n.language, work, {
    agentName: (id) => dir.agentById.get(id)?.name,
    channelName: (id) => channels?.find((c) => c.id === id)?.name,
  });
  // Waiting on someone, in line or coming back later: the words alone, never for how long.
  return line ? (
    <AgentWorkLine line={{ ...line, time: null }} className={className ?? "channel__topic channel__topic--work"} />
  ) : null;
}

/**
 * The step of a run at work in a conversation the reader may open but has not (`work.channelId`, null where they
 * can't): its running call's own words when they read as a person's ("Montando o relatório semanal"), as
 * `runStepWords` says them in that conversation. Null while unknown or when the call's words are a tool's.
 */
function useAskedStep(
  orgId: string,
  work: { runId: string; channelId: string | null } | null,
  locale: string,
): string | null {
  const api = useApi();
  const channelId = work?.channelId ?? null;
  const runId = work?.runId ?? "";
  const { data } = useQuery({
    queryKey: ["org", orgId, "agent-step", channelId, runId],
    queryFn: async () => {
      const runs = channelId ? await api.agents.activeRuns(orgId, channelId) : null;
      const call = runs?.find((r) => r.runId === runId)?.work?.findLast((w) => w.running);
      const own = call ? layWords(call.detail) : null;
      return own ? lowerFirst(own, locale) : null;
    },
    enabled: Boolean(channelId && runId),
    staleTime: 5_000,
    refetchInterval: 10_000,
  });
  return data ?? null;
}
