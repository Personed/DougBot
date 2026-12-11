import { keys, useApi } from "@talos/client";
import { lowerFirst } from "@talos/client/lib/format";
import { agentGrammar } from "@talos/client/lib/grammar";
import { rightHandOf } from "@talos/client/lib/right-hand";
import { useQueryClient } from "@tanstack/react-query";
import type { Href } from "expo-router";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { useToast } from "@/ui";
import { goBack, router } from "@/ui/navigation";
import { useOpenDm } from "../new/useOpenDm";
import { useDirectory, useErrorToast, useOrgId } from "../shared/hooks";
import { genderOf } from "../shared/logic";
import { showActionSheet } from "../shared/PickerSheet";

/**
 * "Pedir ao Doug": opens the right hand's DM with `text` prefilled in the composer. If the workspace has no right
 * hand, navigates natively to `fallbackHref ?? "/agent-new"`.
 */
export function useAskDoug() {
  const dir = useDirectory();
  const openDm = useOpenDm();
  const doug = rightHandOf(dir.agents);
  return useCallback(
    (text?: string, fallbackHref?: Href) => {
      if (doug) void openDm({ agentId: doug.id }, { compose: true, ...(text ? { text } : {}) });
      else router.push((fallbackHref ?? "/agent-new") as never);
    },
    [doug, openDm],
  );
}

/** The agent's settings screen ("Ajustes"). */
export const openAgentSettings = (agentId: string) => router.push(`/agent-settings/${agentId}` as never);

/** The agent's permissions screen ("Permissões"). */
export const openAgentPermissions = (agentId: string) =>
  router.push({ pathname: "/agent-permissions/[id]", params: { id: agentId } });

/** The agent's skills screen ("Habilidades"). */
export const openAgentSkills = (agentId: string) =>
  router.push({ pathname: "/agent-skills/[id]", params: { id: agentId } });

/** Shared Archive / Delete Forever confirmation flow for agent sheets and profiles. */
export function useRemoveAgent(agentId: string, name: string, onRemoved: () => void = goBack) {
  const { t } = useTranslation();
  const api = useApi();
  const orgId = useOrgId();
  const qc = useQueryClient();
  const toast = useToast();
  const failed = useErrorToast();
  const [removing, setRemoving] = useState(false);

  const chooseRemove = useCallback(() => {
    if (removing) return;
    const g = agentGrammar(name);
    const run = (action: () => Promise<unknown>, doneKey: "agentPage.archive.done" | "agentPage.delete.done") => {
      setRemoving(true);
      void action()
        .then(() => {
          void qc.invalidateQueries({ queryKey: keys.agents(orgId) });
          toast({ title: t(doneKey, g), icon: "check" });
          onRemoved();
        })
        .catch(failed)
        .finally(() => setRemoving(false));
    };
    showActionSheet(t("agentPage.settings.danger"), [
      {
        label: t("agentPage.archive.action", g),
        onPress: () =>
          Alert.alert(t("agentPage.archive.title", g), t("agentPage.archive.text", g), [
            { text: t("common.cancel"), style: "cancel" },
            {
              text: t("agentPage.archive.button"),
              style: "destructive",
              onPress: () => run(() => api.agents.archive(orgId, agentId), "agentPage.archive.done"),
            },
          ]),
      },
      {
        label: t("agentPage.delete.action", g),
        destructive: true,
        onPress: () =>
          Alert.alert(
            t("agentPage.delete.title", g),
            `${t("agentPage.delete.goes")}\n\n${t("agentPage.delete.stays")}`,
            [
              { text: t("common.cancel"), style: "cancel" },
              {
                text: t("agentPage.delete.button"),
                style: "destructive",
                onPress: () => run(() => api.agents.purge(orgId, agentId), "agentPage.delete.done"),
              },
            ],
          ),
      },
    ]);
  }, [agentId, api, failed, name, onRemoved, orgId, qc, removing, t, toast]);

  return { removing, chooseRemove };
}

/**
 * "Aumentar orçamento" where an agent stopped at its budget: the right hand's conversation with the ask already
 * written ("Aumenta o orçamento da ROSA"), else the agent's native settings screen.
 */
export function useRaiseBudget() {
  const { t } = useTranslation();
  const dir = useDirectory();
  const ask = useAskDoug();
  return useCallback(
    (agentId: string) => {
      const name = dir.agentById.get(agentId)?.name ?? "";
      ask(t(`mobile.agentLite.raiseBudget${genderOf(name)}`, { name }), `/agent-settings/${agentId}` as Href);
    },
    [ask, dir.agentById, t],
  );
}

/**
 * "Criar agente" on the phone: the right hand's conversation with the ask written ("Quero um agente novo para…",
 * `what` filled in when given), where it proposes one to approve; the native creation screen without a right hand.
 */
export function useCreateAgent() {
  const { t, i18n } = useTranslation();
  const ask = useAskDoug();
  return useCallback(
    (what?: string, site: { channel?: string } = {}) =>
      ask(
        what?.trim()
          ? t("mobile.agentLite.createWhat", { what: lowerFirst(what.trim(), i18n.language) })
          : t("mobile.agentLite.create"),
        (site.channel ? { pathname: "/agent-new", params: { channel: site.channel } } : "/agent-new") as Href,
      ),
    [ask, t, i18n.language],
  );
}
