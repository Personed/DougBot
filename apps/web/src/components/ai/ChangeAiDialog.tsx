import type { Agent, AgentBrain, AiComputer } from "@talos/client";
import { keys, useAgentBrain, useAiAccounts, useApi, useCredentials, useModels, usePlatformKey } from "@talos/client";
import {
  agentModelChip,
  type Intent,
  type IntentPlace,
  intentChoices,
  intentOptions,
  intentPlaces,
  limitedHere,
  movesAccount,
  pricesInReais,
} from "@talos/client/lib/ai-panel";
import { managesAgent } from "@talos/client/lib/audience";
import {
  mayChangeAi,
  modelPickerSave,
  modelPickerUndo,
  ownSignedOut,
  type PickerBefore,
} from "@talos/client/lib/brain-picker";
import { agentGrammar } from "@talos/client/lib/grammar";
import type { PlanChoice } from "@talos/client/lib/no-ai";
import { can } from "@talos/client/lib/permissions";
import { planMeterText } from "@talos/client/lib/plan-usage";
import { modelChoices } from "@talos/client/lib/providers";
import { isRightHand } from "@talos/client/lib/right-hand";
import {
  Button,
  Dialog,
  DialogBody,
  DialogFooter,
  Icon,
  type IconName,
  OptionList,
  PlanMeter,
  ProviderLogo,
  SettingNote,
} from "@talos/ui";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useConnectAi, useMayConnectAi } from "@/components/ConnectAi";
import { LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "./change-ai.css";

const INTENT_ICON: Record<Intent, IconName> = { smart: "bulb", balanced: "swap", fast: "bolt" };

/**
 * "Trocar a IA" (docs/adr/doug-0017-agents-lean.md): an agent's AI changed by intent, Mais inteligente, Equilíbrio or
 * Mais rápida e econômica, each with the model the shared rule picks (`intentChoices`, the phone's too), what it means
 * and what it costs. Nothing changes before "Trocar para …", and its toast undoes it. Every model, account and key is
 * one click away in "Mais opções" (Quem pensa in the agent's Ajustes). With the agent's account at its limit it says so,
 * offers only places with room, each naming its account by who it is, and "Conectar outra conta"; what waited on the
 * old account goes on at once with the new one (ADR doug-0003, addendum 2026-11-28). Opened from the Painel de IA, the
 * alert at the top, the agent's note in its conversation and, for the right hand, its conversation's picker: there it
 * changes the workspace's AI (ADR 0137 §11), what everyone without a plan of their own talks to it through.
 */
export function ChangeAiDialog({ agent, onClose }: { agent: Agent; onClose: () => void }) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const may = mayChangeAi(agent, me.user.id, managesAgent(agent));
  const rightHand = isRightHand(agent);
  const brain = useAgentBrain(org.id, agent.id, may, false, rightHand ? "workspace" : undefined);
  // Whether the computer's own sign-ins are signed in: waited for, so nothing signed out is ever preselected.
  const accounts = useAiAccounts(org.id, may);
  const g = agentGrammar(agent.name);
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={t("aiPanel.dialog.title", g)}
      description={rightHand ? t("rightHand.settings.workspaceHelp", g) : agent.role || undefined}
      closeLabel={t("common.close")}
      width={520}
      className="change-ai"
    >
      {!may ? (
        <>
          <DialogBody>
            <p className="muted">{t("brain.picker.readOnly")}</p>
          </DialogBody>
          <DialogFooter>
            <Button onClick={onClose}>{t("common.close")}</Button>
          </DialogFooter>
        </>
      ) : brain.isPending || (may && accounts.isPending) ? (
        <DialogBody>
          <LoadingList count={3} avatar={false} />
        </DialogBody>
      ) : !brain.data ? (
        <>
          <DialogBody>
            <p className="muted">{t("common.loadFailed")}</p>
          </DialogBody>
          <DialogFooter>
            <Button onClick={() => void brain.refetch()}>{t("common.retry")}</Button>
          </DialogFooter>
        </>
      ) : (
        <Choices agent={agent} view={brain.data} computers={accounts.data?.computers ?? []} onClose={onClose} />
      )}
    </Dialog>
  );
}

function Choices({
  agent,
  view,
  computers,
  onClose,
}: {
  agent: Agent;
  view: AgentBrain;
  computers: AiComputer[];
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const api = useApi();
  const qc = useQueryClient();
  const toast = useToast();
  const models = useModels().data?.models ?? [];
  const credentials = useCredentials(org.id, can(org, "manage_credentials"));
  const platform = usePlatformKey(org.id);
  const choices = modelChoices(models, credentials.data ?? view.keys ?? [], platform.data ?? false);
  const rightHand = isRightHand(agent);
  // The right hand thinks with a plan signed in as an account, never a computer's own sign-in (the server refuses it).
  const own = rightHand ? { ...view, ownSignIn: false } : view;
  const row = computers.find((c) => c.machineId === view.computer?.machineId);
  const offered = { ...own, ownSignedOut: ownSignedOut(own, row) };
  const options = intentOptions(t, i18n.language, offered, agent.ownerUserId, choices, agent.model, models);
  const places = intentPlaces(t, offered, agent.ownerUserId, choices, agent.model, models);
  const stuck = limitedHere(view, places);
  const stuckPlace = stuck ? places.find((p) => p.account === stuck) : undefined;
  const meterText = planMeterText(t, i18n.language);
  const picks = intentChoices(view, options, Date.now(), stuck !== null);
  const connect = useConnectAi();
  const mayConnect = useMayConnectAi();
  // "Claude 2 · ana@estudio.com", a key by its maker's tile: where an option would move the agent to.
  const placeName = (o: IntentPlace) =>
    o.account ? [o.account.label, o.account.who].filter(Boolean).join(" · ") : o.tile.name;
  const currentIntent = picks.find((p) => p.option.current)?.intent;
  // Derived on every render until the person picks, so models and keys that load after the dialog opens still preselect.
  const defaultIntent = currentIntent ?? picks.find((p) => p.intent === "balanced")?.intent ?? picks[0]?.intent;
  const [pickedIntent, setIntent] = useState<Intent | undefined>(undefined);
  const intent = pickedIntent && picks.some((p) => p.intent === pickedIntent) ? pickedIntent : defaultIntent;
  const [busy, setBusy] = useState(false);
  const more = (
    <Button asChild variant="link">
      <Link
        to="/org/$orgId/agents/$agentId"
        params={{ orgId: org.id, agentId: agent.id }}
        search={{ tab: "settings", sec: "brain" }}
        onClick={onClose}
      >
        {t("aiPanel.dialog.more")}
      </Link>
    </Button>
  );

  // Where the agent comes from: the account at its limit, its meter and when it is back, then where it goes on.
  const limitNote = stuck && (
    <div className="change-ai__from">
      <div className="change-ai__from-head">
        {stuckPlace && <ProviderLogo id={stuck.provider ?? stuckPlace.tile.mark} size="xs" />}
        <span className="change-ai__from-name">{[stuck.label, stuck.who].filter(Boolean).join(" · ")}</span>
      </div>
      {stuck.usage && <PlanMeter compact usage={stuck.usage} text={meterText} />}
      <SettingNote icon="alert" danger>
        {t("aiPanel.dialog.limited", {
          account: [stuck.label, stuck.who].filter(Boolean).join(" · "),
          name: agent.name,
        })}
      </SettingNote>
    </div>
  );
  // The computer's own sign-in with nobody signed in: the way in, in place of an option that wouldn't work.
  const signedOut = places.filter((p) => p.account?.signedOut);
  const signInLinks =
    connect &&
    mayConnect &&
    signedOut.map((p) => (
      <Button
        key={p.tile.key}
        variant="link"
        onClick={() => {
          onClose();
          connect.open({ agentId: agent.id, plan: p.tile.key as PlanChoice });
        }}
      >
        {t("connectAi.team.signIn", { plan: p.tile.name })}
      </Button>
    ));
  const connectLink = stuck && connect && mayConnect && (
    <Button
      variant="link"
      icon="plus"
      onClick={() => {
        onClose();
        connect.open({ agentId: agent.id });
      }}
    >
      {t("aiPanel.dialog.connect")}
    </Button>
  );

  if (picks.length === 0)
    return (
      <>
        <DialogBody>
          {limitNote}
          <p className="muted">{t(stuck ? "aiPanel.dialog.noneLimited" : "aiPanel.dialog.none")}</p>
          {signInLinks}
          {connectLink}
        </DialogBody>
        <DialogFooter note={more}>
          <Button onClick={onClose}>{t("common.close")}</Button>
        </DialogFooter>
      </>
    );

  const chosen = picks.find((p) => p.intent === intent)?.option;
  const changes = chosen !== undefined && !chosen.current;
  // The button names the account it moves the agent to, by its name: the email is on the option above it.
  const target =
    chosen && movesAccount(view, chosen)
      ? `${chosen.label} · ${chosen.account?.label ?? chosen.tile.name}`
      : chosen?.label;
  const refresh = () => {
    for (const key of [
      keys.agentBrain(org.id, agent.id),
      keys.agents(org.id),
      keys.aiStatus(org.id),
      keys.aiAccounts(org.id),
    ])
      void qc.invalidateQueries({ queryKey: key });
  };
  const apply = async (input: ReturnType<typeof modelPickerSave>) => {
    if (input.brain)
      await api.agents.setBrain(org.id, agent.id, rightHand ? { ...input.brain, scope: "workspace" } : input.brain);
    if (input.model !== undefined) await api.agents.update(org.id, agent.id, { model: input.model });
  };
  const save = async () => {
    if (!chosen || !changes || busy) return;
    const before: PickerBefore = {
      brain: view.brain,
      account: view.account,
      model: view.model,
      effort: view.effort,
      apiModel: agent.model,
    };
    const saving = modelPickerSave(view, chosen.tile, chosen.account, chosen.model.value);
    setBusy(true);
    try {
      await apply(saving);
      onClose();
      const done = stuck
        ? t("aiPanel.dialog.goesOn", { agent: agent.name, model: target ?? chosen.label })
        : t("brain.picker.saved", { agent: agent.name, model: chosen.label });
      toast.show(done, "success", {
        label: t("brain.picker.undo"),
        run: () =>
          void apply(modelPickerUndo(before, saving))
            .catch(() => toast.show(t("agentPage.work.failed"), "error"))
            .finally(refresh),
      });
    } catch {
      toast.show(t("agentPage.work.failed"), "error");
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const lineOf = (i: Intent, prices: boolean) =>
    i === "smart" ? t(prices ? "aiPanel.dialog.smartKey" : "aiPanel.dialog.smartPlan") : t(`aiPanel.dialog.${i}Line`);

  return (
    <>
      <DialogBody>
        {limitNote}
        {stuck && (
          <p className="change-ai__to small muted">
            <Icon name="arrowDown" size={16} />
            {t("aiPanel.dialog.continuesOn", { name: agent.name })}
          </p>
        )}
        {!currentIntent && !stuck && (
          <p className="small muted">
            {t("aiPanel.dialog.now", { model: agentModelChip(agent, models, t("brain.auto.label")) })}
          </p>
        )}
        <OptionList
          aria-label={t("aiPanel.dialog.title", agentGrammar(agent.name))}
          value={intent ?? ""}
          onValueChange={(v) => setIntent(v as Intent)}
          options={picks.map(({ intent: i, option: o }) => ({
            value: i,
            leading: <Icon name={INTENT_ICON[i]} size={20} />,
            title: t(`aiPanel.dialog.${i}`),
            ...(o.current ? { tag: t("aiPanel.dialog.current") } : {}),
            description: (
              <>
                {movesAccount(view, o)
                  ? `${o.label} · ${t("aiPanel.dialog.onAccount", { account: placeName(o) })}`
                  : `${o.label} · ${lineOf(i, Boolean(o.prices))}`}
                {/* How full the account it would think on is, so the choice says why it is offered. */}
                {o.account?.usage && (
                  <PlanMeter compact usage={o.account.usage} text={meterText} className="change-ai__meter" />
                )}
              </>
            ),
            side: o.prices
              ? t("aiPanel.dialog.price", pricesInReais(o.prices, i18n.language))
              : t("aiPanel.dialog.inPlan"),
          }))}
        />
        {signInLinks}
        {connectLink}
      </DialogBody>
      <DialogFooter note={more}>
        <Button onClick={onClose}>{t("common.cancel")}</Button>
        <Button variant="primary" disabled={!changes} loading={busy} onClick={() => void save()}>
          {chosen && changes ? t("aiPanel.dialog.switchTo", { model: target }) : t("aiPanel.dialog.keep")}
        </Button>
      </DialogFooter>
    </>
  );
}
