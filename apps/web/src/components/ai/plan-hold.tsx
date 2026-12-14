import { useAuthConfig, useComputerSetup } from "@talos/client";
import { type BillingHold, billingEnabled } from "@talos/client/lib/billing";
import { computerEdition } from "@talos/client/lib/computer";
import { planHoldOf } from "@talos/client/lib/no-ai";
import { can } from "@talos/client/lib/permissions";
import { SettingNote } from "@talos/ui";
import { useTranslation } from "react-i18next";
import { BillingLinkButton } from "@/components/BillingLinkButton";
import { useOrg } from "@/components/org-context";

/** The billing hold on this workspace that stops its plans (`planHoldOf`). */
export function usePlanHold() {
  const { org } = useOrg();
  return planHoldOf(computerEdition(useComputerSetup(org.id).data), org.standing);
}

/**
 * A plan a workspace with no TALOS plan in force can't use, in place of its steps: why, and the way to that
 * plan for whoever pays (anyone else reads who can). A hold stops the Model Gateway for keys too, so no key is offered
 * as a way around it.
 */
export function PlanHold({ hold }: { hold: BillingHold }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const config = useAuthConfig().data;
  const canPay = can(org, "manage_billing") && billingEnabled(config);
  return (
    <>
      <SettingNote icon="alert">{t("connectAi.billing")}</SettingNote>
      {canPay ? (
        <span className="ac-acts">
          <BillingLinkButton orgId={org.id} from="hold" size="sm" variant="primary">
            {t(`standing.billing.cta.${hold}`)}
          </BillingLinkButton>
        </span>
      ) : (
        <SettingNote icon="lock">{t("standing.billing.askAdmin")}</SettingNote>
      )}
    </>
  );
}
