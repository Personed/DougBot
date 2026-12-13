import { useOverview } from "@talos/client";
import { Button } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useDecisionsCount } from "@/hooks/useDecisionsCount";
import { useOrg } from "./org-context";
import "./approval-navigation.css";

export function ApprovalsTabs({
  value,
  actions,
}: {
  value: "waiting" | "requests" | "proposals";
  actions?: ReactNode;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const overview = useOverview(org.id).data;
  const total = useDecisionsCount();
  const destinations = [
    { key: "waiting", to: "/org/$orgId/waiting", label: t("places.decisions"), count: total },
    {
      key: "requests",
      to: "/org/$orgId/approvals",
      label: t("approvals.title"),
      count: overview?.approvalsWaitingForMe,
    },
    {
      key: "proposals",
      to: "/org/$orgId/proposals",
      label: t("proposals.title"),
      count: overview?.proposalsWaitingForMe,
    },
  ] as const;
  return (
    <div className="tabs-bar approval-navigation">
      <nav aria-label={t("places.decisions")}>
        {destinations.map(({ key, to, label, count }) => (
          <Button key={key} asChild size="sm" variant="ghost">
            <Link to={to} params={{ orgId: org.id }} aria-current={key === value ? "page" : undefined}>
              {label}
              {count ? <span className="tabular-nums"> {count}</span> : null}
            </Link>
          </Button>
        ))}
      </nav>
      {actions}
    </div>
  );
}
