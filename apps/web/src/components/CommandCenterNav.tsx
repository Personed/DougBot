import { Link } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import "./command-center.css";

/** TALOS Command Center: the product's six operating sections. */
export function CommandCenterNav({ orgId, summary }: { orgId: string; summary?: string }) {
  const { t } = useTranslation();
  return (
    <nav className="command-center" aria-label={t("ux.dashboardTitle")}>
      <Link className="command-center__item" to="/org/$orgId/team" params={{ orgId }}>
        <span>{t("team.title")}</span>
        {summary && <small>{summary}</small>}
      </Link>
      <Link className="command-center__item" to="/org/$orgId/team" params={{ orgId }} search={{ view: "list" }}>
        <span>{t("ux.agentsList")}</span>
      </Link>
      <Link className="command-center__item" to="/org/$orgId/issues" params={{ orgId }}>
        <span>{t("shell.issues")}</span>
      </Link>
      <Link className="command-center__item" to="/org/$orgId/ai" params={{ orgId }}>
        <span>{t("aiPanel.title")}</span>
      </Link>
      <Link className="command-center__item" to="/org/$orgId/notifications" params={{ orgId }}>
        <span>{t("notifications.title")}</span>
      </Link>
      <Link className="command-center__item" to="/org/$orgId/settings" params={{ orgId }}>
        <span>{t("shell.settings")}</span>
      </Link>
    </nav>
  );
}
