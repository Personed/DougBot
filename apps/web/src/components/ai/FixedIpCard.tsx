import type { FixedIp } from "@talos/client";
import { useFixedIp, useSetFixedIp } from "@talos/client";
import { errorText } from "@talos/client/lib/errors";
import { Button, Card, CardFooter, CardHeader, List, Switch } from "@talos/ui";
import type { TFunction } from "i18next";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { PrefRow } from "@/components/NoticePrefs";
import { useOrg } from "@/components/org-context";
import { CreditsLink } from "@/components/wallet/wallet-links";
import { useToast } from "@/lib/toast";

/**
 * Configurações › Uso: the fixed Brazilian IP (docs/adr/doug-0075-ip-fixo.md), a residential address the agents' web
 * traffic leaves through when nobody's computer lends its internet, R$ 5 a month in credits. Its switch and what the
 * wallet said; nothing where the server has none.
 */
export function FixedIpCard() {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const fixed = useFixedIp(org.id);
  const set = useSetFixedIp(org.id);
  const toast = useToast();
  const id = useId();
  const view = fixed.data;
  if (!view?.available) return null;
  const change = (on: boolean) => set.mutate(on, { onError: (e) => toast.show(errorText(t, e)) });
  const stuck = view.on && view.status !== "on";
  return (
    <Card aria-labelledby={`${id}-title`}>
      <CardHeader id={`${id}-title`} icon="globe" title={t("fixedIp.title")} subtitle={t("fixedIp.lead")} />
      <List>
        <PrefRow
          id={`${id}-on`}
          label={t("fixedIp.on")}
          status={view.on ? statusLine(t, view, i18n.language) : undefined}
          control={
            <Switch
              checked={view.on}
              disabled={!view.editable || set.isPending}
              onCheckedChange={change}
              aria-label={t("fixedIp.on")}
            />
          }
        />
      </List>
      <CardFooter>
        {t("fixedIp.price")} <CreditsLink>{t("fixedIp.buy")}</CreditsLink>
        {stuck && view.editable && (
          <>
            {" · "}
            <Button variant="link" loading={set.isPending} onClick={() => change(true)}>
              {t("fixedIp.retry")}
            </Button>
          </>
        )}
      </CardFooter>
    </Card>
  );
}

function statusLine(t: TFunction, view: FixedIp, language: string) {
  if (view.status === "no_credit") return t("fixedIp.state.noCredit");
  if (view.status === "none_available") return t("fixedIp.state.noneAvailable");
  if (view.status === "off") return t("fixedIp.state.off");
  if (!view.renewsAt) return t("fixedIp.state.onNoDate");
  return t("fixedIp.state.on", { date: new Date(view.renewsAt).toLocaleDateString(language) });
}
