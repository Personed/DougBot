import { useHouseAi, useSetHouseAi } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Card, CardFooter, CardHeader, Input, List, Switch } from "@talos/ui";
import type { TFunction } from "i18next";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { PrefRow } from "@/components/NoticePrefs";
import { useOrg } from "@/components/org-context";
import { CreditsLink } from "@/components/wallet/wallet-links";
import { useToast } from "@/lib/toast";

/**
 * Configurações › Uso: the house AI (docs/adr/doug-0047-house-ai.md), the last stand-in of the Doug and the WhatsApp
 * agent when every AI of the workspace fails, paid in the Mídia credits by the token. Its switch, its monthly limit and
 * what it spent; nothing where the server has none.
 */
export function HouseAiCard() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const house = useHouseAi(org.id);
  const set = useSetHouseAi(org.id);
  const toast = useToast();
  const id = useId();
  const view = house.data;
  if (!view?.available) return null;
  return (
    <Card aria-labelledby={`${id}-title`}>
      <CardHeader id={`${id}-title`} icon="sparkle" title={t("houseAi.title")} subtitle={t("houseAi.lead")} />
      <List>
        <PrefRow
          id={`${id}-on`}
          label={t("houseAi.on")}
          status={view.on ? stateLine(t, view.state, view.balance) : undefined}
          control={
            <Switch
              checked={view.on}
              disabled={!view.editable || set.isPending}
              onCheckedChange={(on) => set.mutate({ on }, { onError: (e) => toast.show(errorText(t, e)) })}
              aria-label={t("houseAi.on")}
            />
          }
        />
        {view.on && (
          <MonthlyLimit
            key={view.monthlyCredits ?? "none"}
            limit={view.monthlyCredits}
            spent={view.spentThisMonth}
            editable={view.editable}
          />
        )}
      </List>
      <CardFooter>
        {t("houseAi.price")} <CreditsLink>{t("houseAi.buy")}</CreditsLink>
      </CardFooter>
    </Card>
  );
}

function stateLine(t: TFunction, state: string, balance: number | null) {
  if (state === "empty") return t("houseAi.state.empty");
  if (state === "limit") return t("houseAi.state.limit");
  return balance === null ? t("houseAi.state.ready") : t("houseAi.state.balance", { balance });
}

/** The most credits the house AI may spend here in a month, and what it spent so far. */
function MonthlyLimit({ limit, spent, editable }: { limit: number | null; spent: number; editable: boolean }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const set = useSetHouseAi(org.id);
  const [draft, setDraft] = useState(limit === null ? "" : String(limit));
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const value = draft.trim() === "" ? null : Number(draft);
  const valid = value === null || (Number.isInteger(value) && value >= 0);
  return (
    <div className="ac-list__row jev__body">
      <span className="list-col">
        <label className="ai-accounts__name" htmlFor={`${id}-limit`}>
          {t("houseAi.monthly")}
        </label>
        <span className="lv-limit">
          <Input
            id={`${id}-limit`}
            inputMode="numeric"
            value={draft}
            disabled={!editable}
            invalid={!valid || Boolean(error)}
            placeholder={t("houseAi.monthlyNone")}
            aria-describedby={`${id}-spent`}
            onChange={(e) => {
              setDraft(e.target.value.replace(/[^\d]/g, ""));
              setError(null);
            }}
          />
          {editable && (
            <Button
              variant="primary"
              disabled={!valid || value === limit}
              loading={set.isPending}
              onClick={() => set.mutate({ monthlyCredits: value }, { onError: (e) => setError(errorText(t, e)) })}
            >
              {t("common.save")}
            </Button>
          )}
        </span>
        <span id={`${id}-spent`} className={error ? "small ac-field__error" : "small muted"}>
          {error ?? (limit === null ? t("houseAi.spentNoLimit", { spent }) : t("houseAi.spent", { spent, limit }))}
        </span>
      </span>
    </div>
  );
}
