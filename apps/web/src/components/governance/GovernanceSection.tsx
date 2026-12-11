import { useGovernanceOverview } from "@talos/client";
import { Card, TabPanel, Tabs } from "@talos/ui";
import { useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { AuditSection } from "@/components/Audit";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { AccessAndLimitsTab } from "./AccessAndLimitsTab";
import { ApprovalsTab } from "./ApprovalsTab";
import { AuditPackTab } from "./AuditPackTab";
import { DataFoundationTab } from "./DataFoundationTab";
import { IncidentsTab } from "./IncidentsTab";
import { InventoryTab } from "./InventoryTab";
import { OverviewTab, RecentEvents } from "./OverviewTab";
import { PoliciesTab } from "./PoliciesTab";
import { ReviewsTab } from "./ReviewsTab";
import "./governance.css";

export const GOVERNANCE_TABS = [
  "overview",
  "policies",
  "approvals",
  "access",
  "data",
  "inventory",
  "reviews",
  "incidents",
  "activity",
  "evidence",
] as const;
export type GovernanceTab = (typeof GOVERNANCE_TABS)[number];

const isGovernanceTab = (v: unknown): v is GovernanceTab => GOVERNANCE_TABS.includes(v as GovernanceTab);

/**
 * Settings › Governança (docs/adr/doug-0136-guardrails-and-governance.md): one place for what agents may do here, the
 * workspace's kill switch and what the guardrails stopped. The settings page draws its title and lead; the ten tabs are
 * this section's own, opened on `?tab=` when a link names one. Inventário, Revisões and Incidentes are the AI
 * management system's, Auditoria its evidence pack (docs/adr/doug-0152-auditable-ai-governance.md, parts 2 and 3), and
 * Dados the Data Foundation (docs/adr/doug-0152-data-foundation.md). The server decides who reads and who changes each part
 * (`canEdit`, `canPause`, `canManageAgents`…): the tabs only follow what the overview says.
 */
export function GovernanceSection() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const search = useSearch({ strict: false }) as { tab?: unknown };
  const [tab, setTab] = useState<GovernanceTab>(isGovernanceTab(search.tab) ? search.tab : "overview");
  const overview = useGovernanceOverview(org.id);

  if (overview.isPending) return <LoadingList count={4} avatar={false} />;
  if (!overview.data) {
    return (
      <Card>
        <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
      </Card>
    );
  }
  const data = overview.data;

  return (
    <div className="gov">
      <Tabs
        value={tab}
        onValueChange={setTab}
        label={t("settings.section.governance")}
        // The evidence for an audit only for who may export the audit (docs/adr/doug-0152-auditable-ai-governance.md).
        items={GOVERNANCE_TABS.filter((id) => id !== "evidence" || data.canViewAudit).map((id) => ({
          value: id,
          label: t(`governance.tabs.${id}`),
        }))}
      >
        <TabPanel value={tab}>
          {tab === "overview" && <OverviewTab overview={data} onTabChange={setTab} />}
          {tab === "policies" && <PoliciesTab overview={data} />}
          {tab === "approvals" && <ApprovalsTab overview={data} />}
          {tab === "access" && <AccessAndLimitsTab overview={data} />}
          {tab === "data" && <DataFoundationTab overview={data} />}
          {tab === "inventory" && <InventoryTab />}
          {tab === "reviews" && <ReviewsTab />}
          {tab === "incidents" && <IncidentsTab />}
          {tab === "activity" && (
            <div className="gov__activity">
              {/* The full history for who reads it; anyone else keeps the guardrail events the overview carries. */}
              {data.canViewAudit ? <AuditSection /> : <RecentEvents events={data.recentEvents} />}
            </div>
          )}
          {tab === "evidence" && data.canViewAudit && <AuditPackTab />}
        </TabPanel>
      </Tabs>
    </div>
  );
}
