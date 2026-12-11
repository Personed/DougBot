import type { Agent, Message } from "@talos/client";
import { useAiAccounts } from "@talos/client";
import { managesAgent } from "@talos/client/lib/audience";
import { mayPickModel } from "@talos/client/lib/brain-picker";
import { modelStandInKey } from "@talos/client/lib/plan-usage";
import { planOf } from "@talos/client/lib/plans";
import { EventPill, EventPillAction, Icon } from "@talos/ui";
import { lazy, Suspense, useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";
import { ModelPickerPopover } from "./ModelPicker";

const LazyUseKeyForAll = lazy(() => import("./UseKeyForAll").then((m) => ({ default: m.UseKeyForAll })));

/**
 * Under a reply "Automático" gave with another model because the plan refused the one it maps to
 * (`meta.modelStandIn`), naming neither. Whoever may change the agent gets "Usar o que respondeu em todos" (the key's
 * dialog, on that model) when the key is theirs to share, and "Escolher modelo" (the picker).
 */
export function ModelStandInLine({
  text,
  agent,
  meta,
}: {
  text: string;
  agent?: Agent | undefined;
  meta: Message["meta"];
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const may = mayPickModel(agent, me.user.id, managesAgent(agent));
  const key = may ? modelStandInKey(meta) : null;
  const ai = useAiAccounts(org.id, Boolean(key));
  const account = key
    ? ai.data?.accounts.find((a) => a.id === key.account && a.machineId === key.machineId && a.status === "active")
    : undefined;
  const [all, setAll] = useState(false);
  return (
    <>
      <EventPill
        className="cn-pill cn-pill--part"
        mark={<Icon name="info" size={14} />}
        actions={
          may &&
          agent && (
            <>
              {key && account && planOf(account.provider) && (
                <EventPillAction onClick={() => setAll(true)}>{t("chat.modelStandIn.useAnswered")}</EventPillAction>
              )}
              <ModelPickerPopover
                agent={agent}
                trigger={(open) => (
                  <EventPillAction aria-expanded={open}>{t("chat.modelStandIn.pick")}</EventPillAction>
                )}
              />
            </>
          )
        }
      >
        {text}
      </EventPill>
      {all && account && key && (
        <Suspense fallback={null}>
          <LazyUseKeyForAll account={account} model={key.model} onClose={() => setAll(false)} />
        </Suspense>
      )}
    </>
  );
}
