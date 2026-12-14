import type { NotificationFilter } from "@talos/client";
import { NOTIFICATION_FILTERS } from "@talos/client/lib/notifications";
import { createFileRoute } from "@tanstack/react-router";
import { Main } from "@/components/Main";
import { OpeningNotification } from "@/components/NotificationOpen";
import { notificationsSearch } from "@/lib/push-open-core";
import { NotificationsPage } from "@/pages/NotificationsPage";

/**
 * Notificações: one inbox for everything that involves me. `?open=<id>` opens that notification where the inbox
 * would (a click on a browser notification, ADR 0071), in place of this page.
 */
export const Route = createFileRoute("/org/$orgId/notifications")({
  validateSearch: (search: Record<string, unknown>) => {
    const filter = [...NOTIFICATION_FILTERS, "done" as const].find((key) => search.filter === key);
    return { ...notificationsSearch(search), ...(filter ? { filter } : {}) };
  },
  component: NotificationsRoute,
});

function NotificationsRoute() {
  const { open, filter } = Route.useSearch();
  const navigate = Route.useNavigate();
  // Replace the inbox entry so Back from a specific decision returns to this filter and the router's scroll position.
  const changeFilter = (next: NotificationFilter) => {
    void navigate({ search: next === "all" ? {} : { filter: next }, replace: true, resetScroll: false });
  };
  return (
    <Main>
      {open ? (
        <OpeningNotification id={open} />
      ) : (
        <NotificationsPage inboxFilter={filter} onFilterChange={changeFilter} />
      )}
    </Main>
  );
}
