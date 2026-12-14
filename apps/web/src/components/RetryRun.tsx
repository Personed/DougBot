import type { Agent, LiveRun } from "@talos/client";
import { ApiError, useAgentBrain } from "@talos/client";
import { managesAgent } from "@talos/client/lib/audience";
import { errorText } from "@talos/client/lib/errors";
import { Button } from "@talos/ui";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { type BrainTarget, ModelPickerPopover } from "@/components/ai/ModelPicker";
import { useOrg } from "@/components/org-context";
import { useAgentThinks } from "@/hooks/useAgentThinks";
import { useToast } from "@/lib/toast";
import { useDismissRun } from "@/realtime/context";

type Choice = { model?: string; accountId?: string };

/** "Tentar novamente" on a failed turn: a new run retries it (`POST …/runs/{runId}/retry`), and its failure row goes. */
function useRetryRun(runId: string) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const toast = useToast();
  const dismiss = useDismissRun();
  return useMutation({
    mutationFn: (choice: Choice) => api.agents.retryRun(org.id, runId, choice),
    onSuccess: () => dismiss(runId),
    onError: (err) => {
      // Already retried (by someone else, or before a reload): the row has no job left.
      if (err instanceof ApiError && err.status === 409 && err.code === "run.not_retryable") dismiss(runId);
      toast.show(errorText(t, err), "error");
    },
  });
}

/**
 * The failed turn's way back: "Tentar novamente" on the same AI, and for the agent's owner or managers "Tentar em outro
 * modelo", the agent's own picker whose pick retries the run on that model or account, never saving it on the agent.
 */
export function RetryRunActions({ run, agent }: { run: LiveRun; agent: Agent | undefined }) {
  const { t } = useTranslation();
  const { me } = useOrg();
  const retry = useRetryRun(run.runId);
  const mayChoose = Boolean(agent && (agent.ownerUserId === me.user.id || managesAgent(agent)));
  return (
    <span className="ac-msg__retry">
      <Button
        size="sm"
        variant="default"
        icon="refresh"
        loading={retry.isPending}
        disabled={retry.isPending}
        onClick={() => retry.mutate({})}
      >
        {t("channel.retry")}
      </Button>
      {agent && mayChoose && <RetryOtherModel agent={agent} retry={(c) => retry.mutateAsync(c)} />}
    </span>
  );
}

function RetryOtherModel({ agent, retry }: { agent: Agent; retry: (choice: Choice) => Promise<unknown> }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const brain = useAgentBrain(org.id, agent.id);
  const thinks = useAgentThinks(agent);
  if (!brain.data) return null;
  const target: BrainTarget = {
    view: brain.data,
    apiModel: agent.model,
    // The same kind of AI: a retry changes the model or the account, never the brain.
    kinds: [brain.data.brain],
    thinks: thinks?.text ? thinks : null,
    once: true,
    apply: async (pick, model) => {
      const chosen = model ?? pick?.model ?? undefined;
      const account = pick?.account ?? undefined;
      await retry({ ...(chosen ? { model: chosen } : {}), ...(account ? { accountId: account } : {}) });
    },
    saved: (model) => t("channel.retryWith", { model }),
  };
  return (
    <ModelPickerPopover
      agent={agent}
      target={target}
      trigger={(open) => (
        <Button size="sm" variant="ghost" icon="sparkle" aria-expanded={open}>
          {t("channel.retryOther")}
        </Button>
      )}
    />
  );
}
