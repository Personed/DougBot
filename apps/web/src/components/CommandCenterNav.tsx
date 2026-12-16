import { Icon, useMotionCue } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import "./command-center.css";

/** TALOS Command Center: the product's six operating sections. */
export function CommandCenterNav({ orgId, summary }: { orgId: string; summary?: string }) {
  const { t } = useTranslation();
  const summaryRef = useRef<HTMLParagraphElement>(null);
  useMotionCue(summaryRef, summary, "tab");
  return (
    <div className="command-wrap">
      {summary && (
        <p ref={summaryRef} className="command-summary ac-iconline">
          <Icon name="waiting" size={16} />
          {summary}
        </p>
      )}
      <nav className="command-center" aria-label={t("ux.dashboardTitle")}>
        <Link className="command-center__item" to="/org/$orgId/team" params={{ orgId }}>
          <Icon name="members" size={18} />
          <span>{t("team.title")}</span>
        </Link>
        <Link className="command-center__item" to="/org/$orgId/team" params={{ orgId }} search={{ view: "list" }}>
          <Icon name="agent" size={18} />
          <span>{t("ux.agentsList")}</span>
        </Link>
        <Link className="command-center__item" to="/org/$orgId/issues" params={{ orgId }}>
          <Icon name="issues" size={18} />
          <span>{t("shell.issues")}</span>
        </Link>
        <Link className="command-center__item" to="/org/$orgId/ai" params={{ orgId }}>
          <Icon name="bolt" size={18} />
          <span>{t("aiPanel.title")}</span>
        </Link>
        <Link className="command-center__item" to="/org/$orgId/notifications" params={{ orgId }}>
          <Icon name="bell" size={18} />
          <span>{t("notifications.title")}</span>
        </Link>
        <Link className="command-center__item" to="/org/$orgId/settings" params={{ orgId }}>
          <Icon name="settings" size={18} />
          <span>{t("shell.settings")}</span>
        </Link>
      </nav>
    </div>
  );
}
