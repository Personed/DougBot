import type { GovernanceOverview } from "@talos/client";
import { can } from "@talos/client/lib/permissions";
import { Card, CardHeader, Icon } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { AccessMatrixSection } from "@/components/AccessLevels";
import { MemoryReviewCard } from "@/components/MemoryReviewCard";
import { useOrg } from "@/components/org-context";
import { SeparateOperationCard } from "@/components/SeparateOperationCard";
import { WorkspaceUsageCapsCard } from "@/components/UsageCapsCard";

/**
 * Governança › Acesso e limites (docs/adr/doug-0136-guardrails-and-governance.md): how far apart this workspace keeps
 * its work, where roles and the Vault are set, which agent reaches what, the usage caps and the memory's reviewer. Each
 * card keeps its own permission checks; this tab only puts them in one place.
 */
export function AccessAndLimitsTab({ overview }: { overview: GovernanceOverview }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const iso = overview.isolationSummary;
  const facts = [
    {
      key: "separateOperation",
      label: t("governance.access.separateOperation"),
      value: t(iso.separateOperation ? "governance.access.on" : "governance.access.off"),
    },
    { key: "keptNames", label: t("governance.access.keptNames"), value: iso.keptNamesCount },
    { key: "isolatedChannels", label: t("governance.access.isolatedChannels"), value: iso.isolatedChannelsCount },
    {
      key: "restrictedBrowser",
      label: t("governance.access.restrictedBrowser"),
      value: iso.restrictedBrowserChannelsCount,
    },
  ];
  return (
    <>
      <Card aria-labelledby="gov-isolation">
        <CardHeader id="gov-isolation" icon="lock" title={t("governance.access.isolation")} />
        <dl className="gov-facts">
          {facts.map((f) => (
            <div key={f.key} className="gov-facts__item">
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      </Card>
      <Card aria-labelledby="gov-matrix">
        <CardHeader
          id="gov-matrix"
          icon="members"
          title={t("governance.access.matrix")}
          subtitle={t("governance.access.matrixText")}
        />
        <div className="gov-acts">
          {can(org, "manage_roles") && (
            <Link
              to="/org/$orgId/settings/$section"
              params={{ orgId: org.id, section: "roles" }}
              className="ac-link ac-iconline"
            >
              {t("governance.access.openRoles")}
              <Icon name="arrowRight" size={14} />
            </Link>
          )}
          <Link
            to="/org/$orgId/settings/$section"
            params={{ orgId: org.id, section: "vault" }}
            className="ac-link ac-iconline"
          >
            {t("governance.access.openVault")}
            <Icon name="arrowRight" size={14} />
          </Link>
        </div>
      </Card>
      {overview.canManageAgents && <AccessMatrixSection />}
      <WorkspaceUsageCapsCard />
      <SeparateOperationCard />
      <MemoryReviewCard />
    </>
  );
}
