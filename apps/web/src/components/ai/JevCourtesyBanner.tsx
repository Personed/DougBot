import { useJevKey } from "@talos/client";
import { courtesyReminder, reminderDay } from "@talos/client/lib/jev-courtesy";
import { Button, Icon } from "@talos/ui";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useOrg } from "@/components/org-context";

const HIDDEN_KEY = "talos.jevCourtesy.hiddenOn";

function hiddenToday() {
  try {
    return localStorage.getItem(HIDDEN_KEY) === reminderDay();
  } catch {
    return false;
  }
}

/**
 * TALOS's courtesy week of Jev (docs/adr/doug-0105-jev-courtesy-relay.md): every day of the week, a line on top of
 * the work area for the server's owner (the only one `useJevKey` answers) with the days left and the way to connect
 * their own key, and once it ended with no key, that Jev is off. Hidden, it comes back the next day.
 */
export function JevCourtesyBanner() {
  const { t } = useTranslation();
  const { org } = useOrg();
  const jev = useJevKey().data;
  const [hidden, setHidden] = useState(hiddenToday);
  const reminder = courtesyReminder(jev);
  if (!reminder || hidden) return null;
  const hide = () => {
    try {
      localStorage.setItem(HIDDEN_KEY, reminderDay());
    } catch {
      // Without storage it hides until the page loads again.
    }
    setHidden(true);
  };
  const title =
    reminder.kind === "ended"
      ? t("jev.courtesy.banner.endedTitle")
      : reminder.lastDay
        ? t("jev.courtesy.banner.today")
        : t("jev.courtesy.banner.title", { count: reminder.days });
  return (
    <section className="outages" aria-label={t("jev.courtesy.banner.label")}>
      <div className="outage hold-banner" role="status">
        <Icon name="agent" size={20} className="outage__icon" />
        <span className="outage__text">
          <b>{title}</b>
          <span>{t(reminder.kind === "ended" ? "jev.courtesy.banner.endedSub" : "jev.courtesy.banner.sub")}</span>
        </span>
        <span className="outage__acts">
          <Button asChild size="sm" variant="primary">
            <Link to="/org/$orgId/settings/$section" params={{ orgId: org.id, section: "usage" }} hash="jev">
              {t("jev.courtesy.banner.connect")}
            </Link>
          </Button>
        </span>
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="close"
          className="outage__close"
          aria-label={t("jev.courtesy.banner.hide")}
          onClick={hide}
        />
      </div>
    </section>
  );
}
